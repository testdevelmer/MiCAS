import { WorkspaceFeedback } from '../components/ui/WorkspaceFeedback.tsx';
import { callDirectionLabel, callLabel, callCategory, callingParty, calledParty } from '../lib/call-category.ts';
import { escapeCsvCell, escapeTsvCell } from '../lib/csv.ts';
import {
  AlertTriangle,
  ArrowDown,
  ArrowLeftRight,
  ArrowUp,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Filter,
  Network,
  PhoneIncoming,
  PhoneOff,
  PhoneOutgoing,
  RefreshCw,
  Search,
  UserX,
  X,
} from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CallDetailDrawer } from '../components/CallDetailDrawer.tsx';
import { PageHeader } from '../components/ui/PageHeader.tsx';
import { SegmentedControl } from '../components/ui/SegmentedControl.tsx';
import { Tabs, getTabId, getTabPanelId } from '../components/ui/Tabs.tsx';
import { useToast } from '../components/ui/ToastRegion.tsx';
import { apiFetch, formatDuration, formatPhp, formatTimestamp } from '../lib/api.ts';
import { formatServerTime } from '../lib/date.ts';
import { formatEmployeeExtension, formatPartyWithEmployee } from '../lib/formatEmployeeExtension.ts';
import { ResolveDirectoryEntry, type DirectoryTarget } from '../components/ResolveDirectoryEntry.tsx';
import type { CallRouteQuery, CallsViewMode } from '../lib/router.ts';
import type {
  UserRole,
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
  userRole: UserRole;
  siteFilter: string;
  initialFilters?: CallFilterPreset | null;
  initialRouteQuery?: CallRouteQuery | null;
  onRouteQueryChange?: (query: CallRouteQuery | null) => void;
  onClearInitialFilters?: () => void;
}

interface UnknownIdentifier {
  identifier: string;
  pbxId: number | null;
  pbxName: string | null;
  siteName: string | null;
  callCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
}

type SortKey = 'started_at' | 'duration' | 'base_cost' | 'charge' | 'total_with_tax';
type TableDensity = 'comfortable' | 'compact';

const CALLS_LIMIT_STORAGE_KEY = 'micas_calls_limit';
const CALLS_DENSITY_STORAGE_KEY = 'micas_calls_density';

function readStoredPageSize(): number {
  try {
    const raw = Number(window.localStorage.getItem(CALLS_LIMIT_STORAGE_KEY));
    if (raw === 25 || raw === 50 || raw === 100) return raw;
  } catch {
    // ignore storage errors
  }
  return 25;
}

function readStoredDensity(): TableDensity {
  try {
    const raw = window.localStorage.getItem(CALLS_DENSITY_STORAGE_KEY);
    if (raw === 'compact' || raw === 'comfortable') return raw;
  } catch {
    // ignore storage errors
  }
  return 'comfortable';
}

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
  PRIVATE_TRUNK: { ...EMPTY_BUCKET },
  TRANSIT: { ...EMPTY_BUCKET },
  UNKNOWN: { ...EMPTY_BUCKET },
};

const EMPTY_UNKNOWN_SUMMARY = {
  totalCalls: 0,
  missingDirectoryCalls: 0,
  unassignedOnDateCalls: 0,
  distinctExtensions: 0,
};

const EMPTY_ZERO_SUMMARY = {
  totalAssignedInventory: 0,
  zeroUsageCount: 0,
  genuineZeroUsageCount: 0,
  collectionGapCount: 0,
  sitesWithGapsCount: 0,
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
  const [pesos, fraction = ''] = trimmed.split('.');
  const centavos = Number(pesos + fraction.padEnd(2, '0'));
  return Number.isSafeInteger(centavos) ? String(centavos) : null;
}

function getCallResolvedExtension(c: CallRecordRow): string {
  const raw = (c.resolved_extension ?? c.extension_number ?? '').trim();
  if (raw) return raw;
  const fallback = (c.direction === 'INBOUND' ? c.called_party : c.calling_party)?.trim() || '';
  if (!fallback || /^(system|unknown)$/i.test(fallback) || /^[txc]\d+$/i.test(fallback)) return '';
  return fallback;
}

function formatCallOwnerExtension(c: CallRecordRow): string {
  return formatEmployeeExtension(c.employee_name, getCallResolvedExtension(c), c.site_name);
}

export function CallRecordsView({
  userRole,
  siteFilter,
  initialFilters,
  initialRouteQuery,
  onRouteQueryChange,
  onClearInitialFilters,
}: CallRecordsViewProps) {
  const toast = useToast();
  const [viewMode, setViewMode] = useState<CallsViewMode>(
    initialFilters?.view || initialRouteQuery?.view || 'calls',
  );

  // Main Call Records state
  const [calls, setCalls] = useState<CallRecordRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(initialRouteQuery?.page && initialRouteQuery.page > 0 ? initialRouteQuery.page : 1);
  const [pageSize, setPageSize] = useState<number>(() =>
    initialRouteQuery?.limit === 25 || initialRouteQuery?.limit === 50 || initialRouteQuery?.limit === 100
      ? initialRouteQuery.limit
      : readStoredPageSize(),
  );
  const [density, setDensity] = useState<TableDensity>(() => readStoredDensity());
  const [directionCounts, setDirectionCounts] = useState<{ ALL: number; OUTBOUND: number; INBOUND: number; INTERNAL: number; PRIVATE_TRUNK: number }>({
    ALL: 0,
    OUTBOUND: 0,
    INBOUND: 0,
    INTERNAL: 0,
    PRIVATE_TRUNK: 0,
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
    Pick<CallFilterPreset, 'extensionNumber' | 'extensionSource' | 'pbxId' | 'employeeId'> | null | undefined
  >(initialFilters);
  const extensionNumber = extensionScope?.extensionNumber;
  const extensionSource = extensionScope?.extensionSource;
  const pbxId = extensionScope?.pbxId;
  const employeeId = extensionScope?.employeeId;
  const [reportType, setReportType] = useState(initialFilters?.reportType || '');
  const [trunkKey, setTrunkKey] = useState<string>(initialFilters?.trunkKey || '');
  const [primaryTrunkKey, setPrimaryTrunkKey] = useState(initialFilters?.primaryTrunkKey || '');
  const [trunkLabel, setTrunkLabel] = useState<string>(initialFilters?.trunkLabel || '');
  const [scopeLabel, setScopeLabel] = useState<string>(initialFilters?.scopeLabel || '');
  const [defaultDrawerTab, setDefaultDrawerTab] = useState<CallFilterPreset['defaultDrawerTab']>(initialFilters?.defaultDrawerTab);

  const [repeatMin, setRepeatMin] = useState(initialFilters?.repeatMin);
  const [afterHoursOnly, setAfterHoursOnly] = useState(Boolean(initialFilters?.afterHours));
  const [sortBy, setSortBy] = useState<SortKey>(initialRouteQuery?.sortBy || 'started_at');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(initialRouteQuery?.sortDir || 'desc');

  const [filtersOpen, setFiltersOpen] = useState(() =>
    Boolean(
      (initialFilters?.destinationType && initialFilters.destinationType !== 'ALL') ||
        (initialFilters?.outcome && initialFilters.outcome !== 'ALL') ||
        (initialFilters?.billingStatus && initialFilters.billingStatus !== 'ALL') ||
        initialFilters?.startDate ||
        initialFilters?.endDate ||
        initialFilters?.minDur !== undefined ||
        initialFilters?.minBaseCost !== undefined ||
        initialFilters?.maxBaseCost !== undefined ||
        initialFilters?.minSubtotal !== undefined ||
        initialFilters?.minCost !== undefined ||
        initialFilters?.maxSubtotal !== undefined ||
        initialFilters?.minTotalWithTax !== undefined ||
        initialFilters?.maxTotalWithTax !== undefined,
    ),
  );

  const [mapping, setMapping] = useState<DirectoryTarget | null>(null);
  const [identifierResult, setIdentifierResult] = useState<{ view: CallsViewMode; items: UnknownIdentifier[] }>();
  const unknownIdentifiers = identifierResult?.view === viewMode ? identifierResult.items : [];
  const canEditOrganization = userRole === 'Super Administrator' || userRole === 'System Administrator';
  const canMap = canEditOrganization || (viewMode === 'unknown_account_codes' && userRole === 'Billing Administrator');
  const isExtensionView = viewMode === 'unknown_extensions';
  const isTrunkView = viewMode === 'unknown_trunks';
  const isExceptionView = isExtensionView || isTrunkView || viewMode === 'unknown_account_codes';

  // Unknown Extensions view state
  const [exceptionGroup, setExceptionGroup] = useState(initialRouteQuery?.exceptionGroup);
  const [unknownExceptionType, setUnknownExceptionType] = useState<'ALL' | 'missing_directory' | 'unassigned_on_date'>(initialRouteQuery?.exceptionType ?? 'ALL');
  const [unknownCalls, setUnknownCalls] = useState<UnknownExtensionCallRow[]>([]);
  const [unknownSummary, setUnknownSummary] = useState(EMPTY_UNKNOWN_SUMMARY);
  const [unknownByExtension, setUnknownByExtension] = useState<UnknownExtensionSummaryItem[]>([]);
  const [unknownTotal, setUnknownTotal] = useState(0);
  const [unknownPage, setUnknownPage] = useState(isExceptionView ? initialRouteQuery?.page ?? 1 : 1);

  // Zero Usage view state
  const [zeroSilenceFilter, setZeroSilenceFilter] = useState<'ALL' | 'genuine' | 'gap'>(initialRouteQuery?.silenceFilter ?? 'ALL');
  const [zeroRows, setZeroRows] = useState<ZeroUsageExtensionRow[]>([]);
  const [zeroSiteGaps, setZeroSiteGaps] = useState<SiteCollectionGap[]>([]);
  const [zeroPeriod, setZeroPeriod] = useState<{ start: string; end: string }>({ start: '', end: '' });
  const [zeroSummary, setZeroSummary] = useState(EMPTY_ZERO_SUMMARY);
  const [zeroTotal, setZeroTotal] = useState(0);
  const [zeroPage, setZeroPage] = useState(initialRouteQuery?.view === 'zero_usage' ? initialRouteQuery.page ?? 1 : 1);

  const [exportOpen, setExportOpen] = useState(false);
  const [exportingAll, setExportingAll] = useState(false);
  const [exportProgress, setExportProgress] = useState<{ fetched: number; total: number } | null>(null);
  const exportAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [selectedCallId, setSelectedCallId] = useState<number | null>(
    initialRouteQuery?.callId && initialRouteQuery.callId > 0 ? initialRouteQuery.callId : null,
  );
  const routeCallId = initialRouteQuery?.callId && initialRouteQuery.callId > 0 ? initialRouteQuery.callId : null;
  useEffect(() => {
    setSelectedCallId(routeCallId);
  }, [routeCallId]);
  const initialPagePendingRef = useRef(
    Boolean(initialRouteQuery?.page && initialRouteQuery.page > 1),
  );

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CALLS_LIMIT_STORAGE_KEY, String(pageSize));
    } catch {
      // ignore storage errors
    }
  }, [pageSize]);

  useEffect(() => {
    try {
      window.localStorage.setItem(CALLS_DENSITY_STORAGE_KEY, density);
    } catch {
      // ignore storage errors
    }
  }, [density]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      loadSeqRef.current++;
      loadAbortRef.current?.abort();
      exportAbortRef.current?.abort();
    };
  }, []);

  useLayoutEffect(() => {
    if (!onRouteQueryChange) return;
    const next: CallRouteQuery = {};
    if (viewMode !== 'calls') next.view = viewMode;
    if (direction !== 'ALL') next.direction = direction;
    if (destType !== 'ALL') next.destinationType = destType;
    if (outcome !== 'ALL') next.outcome = outcome;
    if (billingStatus !== 'ALL') next.billingStatus = billingStatus;
    if (debouncedSearch.trim()) {
      next.search = debouncedSearch.trim();
      if (searchField !== 'any') next.searchField = searchField;
      if (searchOp !== 'contains') next.searchOp = searchOp;
    }
    if (startDate) next.startDate = startDate;
    if (endDate) next.endDate = endDate;
    if (minDur.trim() !== '' && /^\d+$/.test(minDur.trim())) next.minDur = Number(minDur.trim());
    if (repeatMin) next.repeatMin = repeatMin;
    if (afterHoursOnly) next.afterHours = true;
    if (sortBy !== 'started_at' || sortDir !== 'desc') {
      next.sortBy = sortBy;
      next.sortDir = sortDir;
    }
    if (viewMode === 'calls' && (pageSize !== 25 || page > 1)) next.limit = pageSize;
    const activePage = viewMode === 'calls' ? page : isExceptionView ? unknownPage : zeroPage;
    if (activePage > 1) next.page = activePage;
    if (isExtensionView && exceptionGroup) next.exceptionGroup = exceptionGroup;
    if (unknownExceptionType !== 'ALL') next.exceptionType = unknownExceptionType;
    if (zeroSilenceFilter !== 'ALL') next.silenceFilter = zeroSilenceFilter;
    if (departmentId !== null) next.departmentId = departmentId;
    if (billingPeriodId !== null) next.billingPeriodId = billingPeriodId;
    if (overrideSiteId !== null) next.siteId = overrideSiteId;
    if (pbxId !== undefined) next.pbxId = pbxId;
    if (employeeId !== undefined) next.employeeId = employeeId;
    if (extensionNumber !== undefined) next.extensionNumber = extensionNumber;
    if (extensionSource) next.extensionSource = extensionSource;
    if (reportType) next.reportType = reportType;
    if (primaryTrunkKey) next.primaryTrunkKey = primaryTrunkKey;
    if (trunkKey) next.trunkKey = trunkKey;
    if (defaultDrawerTab) next.defaultDrawerTab = defaultDrawerTab;
    for (const [key, input] of [
      ['minBaseCost', minBaseCostPhp], ['maxBaseCost', maxBaseCostPhp],
      ['minSubtotal', minSubtotalPhp], ['maxSubtotal', maxSubtotalPhp],
      ['minTotalWithTax', minTotalWithTaxPhp], ['maxTotalWithTax', maxTotalWithTaxPhp],
    ] as const) {
      const amount = phpInputToCentavos(input);
      if (amount !== null) next[key] = Number(amount);
    }
    if (selectedCallId && selectedCallId > 0) next.callId = selectedCallId;
    onRouteQueryChange(Object.keys(next).length > 0 ? next : null);
  }, [
    onRouteQueryChange,
    viewMode,
    direction,
    destType,
    outcome,
    billingStatus,
    debouncedSearch,
    searchField,
    searchOp,
    startDate,
    endDate,
    minDur,
    repeatMin,
    afterHoursOnly,
    sortBy,
    sortDir,
    pageSize,
    page,
    selectedCallId, unknownPage, zeroPage, exceptionGroup, unknownExceptionType, zeroSilenceFilter,
    departmentId, billingPeriodId, overrideSiteId, pbxId, employeeId, extensionNumber, extensionSource, reportType, trunkKey, primaryTrunkKey, defaultDrawerTab,
    minBaseCostPhp, maxBaseCostPhp, minSubtotalPhp, maxSubtotalPhp, minTotalWithTaxPhp, maxTotalWithTaxPhp,
  ]);

  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);

  function buildCallsQueryParams(targetPage: number, targetLimit: number): URLSearchParams {
    if (startDate && endDate && startDate > endDate) throw new Error('Start date must be on or before end date.');
    const qs = new URLSearchParams({
      page: String(targetPage),
      limit: String(targetLimit),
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
    if (extensionSource) qs.set('extensionSource', extensionSource);
    if (departmentId !== null) qs.set('departmentId', String(departmentId));
    if (billingPeriodId !== null) qs.set('billingPeriodId', String(billingPeriodId));
    if (reportType) qs.set('reportType', reportType);
    if (primaryTrunkKey) qs.set('primaryTrunkKey', primaryTrunkKey);
    if (trunkKey) qs.set('trunkKey', trunkKey);
    if (debouncedSearch.trim()) {
      qs.set('search', debouncedSearch.trim());
      qs.set('searchField', searchField);
      qs.set('searchOp', searchOp);
    }
    if (startDate) qs.set('startDate', startDate);
    if (endDate) qs.set('endDate', endDate);
    if (minDur.trim()) {
      if (!/^\d+$/.test(minDur.trim()) || !Number.isSafeInteger(Number(minDur))) {
        throw new Error('Enter minimum duration as a whole number of seconds, zero or greater.');
      }
      qs.set('minDur', minDur.trim());
    }

    for (const [field, label, low, high] of [
      ['BaseCost', 'Carrier cost', minBaseCostPhp, maxBaseCostPhp],
      ['Subtotal', 'Subscriber subtotal', minSubtotalPhp, maxSubtotalPhp],
      ['TotalWithTax', 'Total including tax', minTotalWithTaxPhp, maxTotalWithTaxPhp],
    ]) {
      const min = phpInputToCentavos(low);
      const max = phpInputToCentavos(high);
      if ((low.trim() && min === null) || (high.trim() && max === null)) {
        throw new Error(`${label} must be zero or greater with at most two decimal places.`);
      }
      if (min !== null && max !== null && Number(min) > Number(max)) {
        throw new Error(`${label} minimum must be less than or equal to the maximum.`);
      }
      if (min !== null) qs.set('min' + field, min);
      if (max !== null) qs.set('max' + field, max);
    }
    if (repeatMin) qs.set('repeatMin', String(repeatMin));
    if (afterHoursOnly) qs.set('afterHours', '1');
    return qs;
  }

  async function loadCalls(targetPage = page, targetLimit = pageSize) {
    const seq = ++loadSeqRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoading(true);
    setErrorMsg('');
    try {
      const qs = buildCallsQueryParams(targetPage, targetLimit);

      const res = await apiFetch<{
        items: CallRecordRow[];
        total: number;
        page: number;
        directionCounts?: { ALL: number; OUTBOUND: number; INBOUND: number; INTERNAL: number; PRIVATE_TRUNK: number };
        directionSummary?: CallDirectionSummary;
      }>(`/api/v1/calls?${qs}`, { signal: controller.signal });
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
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
          ...EMPTY_DIRECTION_SUMMARY,
          ALL: { ...EMPTY_BUCKET, count: res.directionCounts.ALL },
          OUTBOUND: { ...EMPTY_BUCKET, count: res.directionCounts.OUTBOUND },
          INBOUND: { ...EMPTY_BUCKET, count: res.directionCounts.INBOUND },
          INTERNAL: { ...EMPTY_BUCKET, count: res.directionCounts.INTERNAL },
          PRIVATE_TRUNK: { ...EMPTY_BUCKET, count: res.directionCounts.PRIVATE_TRUNK },
        });
      }
      setSummaryLoaded(true);
    } catch (err) {
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setCalls([]);
      setTotal(0);
      setSummaryLoaded(false);
      setDirectionSummary(EMPTY_DIRECTION_SUMMARY);
      setDirectionCounts({ ALL: 0, INBOUND: 0, OUTBOUND: 0, INTERNAL: 0, PRIVATE_TRUNK: 0 });
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load call records');
    } finally {
      if (seq === loadSeqRef.current && !controller.signal.aborted) {
        setLoading(false);
      }
    }
  }

  async function loadExceptions(targetPage = unknownPage) {
    const seq = ++loadSeqRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoading(true);
    setErrorMsg('');
    try {
      if (startDate && endDate && startDate > endDate) throw new Error('Start date must be on or before end date.');
      const qs = new URLSearchParams({
        view: viewMode,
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

      if (isExtensionView && exceptionGroup) {
        qs.set('exceptionPbx', String(exceptionGroup.pbxId));
        qs.set('exceptionExt', exceptionGroup.extensionNumber);
      }
      if (!isExtensionView) {
        const res = await apiFetch<{ items: UnknownIdentifier[]; total: number; page: number }>(`/api/v1/calls/exceptions?${qs}`, {
          signal: controller.signal,
        });
        if (seq !== loadSeqRef.current || controller.signal.aborted) return;
        setIdentifierResult({ view: viewMode, items: res.items });
        setUnknownTotal(res.total);
        setUnknownPage(res.page);
        return;
      }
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
      }>(`/api/v1/calls/exceptions?${qs}`, { signal: controller.signal });
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setUnknownSummary(res.summary);
      setUnknownByExtension(res.summaryByExtension ?? []);
      setUnknownCalls(res.items);
      setUnknownTotal(res.total);
      setUnknownPage(res.page);
    } catch (err) {
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setUnknownCalls([]);
      setIdentifierResult(undefined);
      setUnknownByExtension([]);
      setUnknownSummary(EMPTY_UNKNOWN_SUMMARY);
      setUnknownTotal(0);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load unknown identifiers');
    } finally {
      if (seq === loadSeqRef.current && !controller.signal.aborted) setLoading(false);
    }
  }

  async function loadZeroUsage(targetPage = zeroPage) {
    const seq = ++loadSeqRef.current;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    setLoading(true);
    setErrorMsg('');
    try {
      if (startDate && endDate && startDate > endDate) throw new Error('Start date must be on or before end date.');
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
      }>(`/api/v1/calls/exceptions?${qs}`, { signal: controller.signal });
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setZeroPeriod({ start: res.periodStart, end: res.periodEnd });
      setZeroSummary(res.summary);
      setZeroSiteGaps(res.siteGaps ?? []);
      setZeroRows(res.items);
      setZeroTotal(res.total);
      setZeroPage(res.page);
    } catch (err) {
      if (seq !== loadSeqRef.current || controller.signal.aborted) return;
      setZeroPeriod({ start: '', end: '' });
      setZeroRows([]);
      setZeroSiteGaps([]);
      setZeroSummary(EMPTY_ZERO_SUMMARY);
      setZeroPage(1);
      setZeroTotal(0);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load zero usage inventory');
    } finally {
      if (seq === loadSeqRef.current && !controller.signal.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const target = initialPagePendingRef.current ? initialRouteQuery?.page ?? 1 : 1;
    initialPagePendingRef.current = false;
    if (viewMode === 'calls') loadCalls(target, pageSize);
    else if (isExceptionView) loadExceptions(target);
    else loadZeroUsage(target);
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
    extensionSource,
    departmentId,
    billingPeriodId,
    reportType,
    trunkKey,
    primaryTrunkKey,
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
    repeatMin,
    afterHoursOnly,
    sortBy,
    sortDir,
    pageSize,
    unknownExceptionType,
    exceptionGroup,
    zeroSilenceFilter,
  ]);

  function handleClearScopeOnly() {
    setDepartmentId(null);
    setDepartmentName('');
    setBillingPeriodId(null);
    setPeriodLabel('');
    setOverrideSiteId(null);
    setExtensionScope(null);
    setReportType('');
    setPrimaryTrunkKey('');
    setTrunkKey('');
    setTrunkLabel('');
    setScopeLabel('');
    setDefaultDrawerTab(undefined);
    onClearInitialFilters?.();
  }

  function resetExceptionFilters() {
    setSearch('');
    setDebouncedSearch('');
    setStartDate('');
    setEndDate('');
    setOverrideSiteId(null);
    if (isExtensionView) {
      setExceptionGroup(undefined);
      setUnknownExceptionType('ALL');
    } else if (viewMode === 'zero_usage') {
      setDepartmentId(null);
      setDepartmentName('');
      setZeroSilenceFilter('ALL');
    }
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
    setReportType('');
    setPrimaryTrunkKey('');
    setTrunkKey('');
    setTrunkLabel('');
    setScopeLabel('');
    setDefaultDrawerTab(undefined);
    setRepeatMin(undefined);
    setAfterHoursOnly(false);
    setExceptionGroup(undefined);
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

  function buildExportRows(sourceRows: CallRecordRow[]) {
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
    const rows = sourceRows.map((c) => [
      formatTimestamp(c.started_at),
      c.pbx_name,
      formatCallOwnerExtension(c),
      formatPartyWithEmployee(callingParty(c), c.calling_employee_name),
      formatPartyWithEmployee(calledParty(c), c.called_employee_name),
      c.normalized_number || c.dialed_digits || '',
      callDirectionLabel(c),
      callLabel(c.destination_type),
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

  function getExportFilename(prefix: string): string {
    if (startDate && endDate) return `micas_calls_${startDate}_to_${endDate}.csv`;
    if (startDate) return `micas_calls_from_${startDate}.csv`;
    if (endDate) return `micas_calls_until_${endDate}.csv`;
    return `${prefix}.csv`;
  }

  function triggerCsvDownload(sourceRows: CallRecordRow[], filename: string) {
    const { header, rows } = buildExportRows(sourceRows);
    const csv = `\uFEFF${[header, ...rows].map((r) => r.map(escapeCsvCell).join(',')).join('\r\n')}`;
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function handleDownloadCsv() {
    triggerCsvDownload(calls, getExportFilename(`micas_calls_page_${page}`));
    toast.success(`Exported ${calls.length.toLocaleString()} call record(s) from page ${page}.`);
  }

  async function handleExportAllFiltered() {
    if (total === 0 || exportingAll) return;
    const controller = new AbortController();
    exportAbortRef.current = controller;
    setExportingAll(true);
    setExportProgress({ fetched: 0, total });
    try {
      const collected: CallRecordRow[] = [];
      const batchSize = 100;
      const expectedTotal = total;
      let nextPage = 1;
      while (true) {
        if (controller.signal.aborted) break;
        const qs = buildCallsQueryParams(nextPage, batchSize);
        const res = await apiFetch<{
          items: CallRecordRow[];
          total: number;
          page: number;
        }>(`/api/v1/calls?${qs}`, { signal: controller.signal });
        if (res.total !== expectedTotal || res.page !== nextPage ||
            res.items.length !== Math.min(batchSize, expectedTotal - collected.length)) {
          throw new Error('Call records changed during export. Refresh and retry.');
        }
        collected.push(...res.items);
        if (mountedRef.current && !controller.signal.aborted) {
          setExportProgress({ fetched: collected.length, total: Math.max(res.total, collected.length) });
        }
        if (collected.length === expectedTotal) break;
        nextPage += 1;
      }
      if (!controller.signal.aborted) {
        if (new Set(collected.map(call => call.id)).size !== expectedTotal) {
          throw new Error('Call records changed during export. Refresh and retry.');
        }
        triggerCsvDownload(collected, getExportFilename('micas_calls_all'));
        if (mountedRef.current) {
          toast.success(`Exported ${collected.length.toLocaleString()} filtered call record(s).`);
        }
      } else if (mountedRef.current) {
        toast.info('Export cancelled.');
      }
    } catch (err) {
      if (controller.signal.aborted) {
        if (mountedRef.current) toast.info('Export cancelled.');
      } else if (mountedRef.current) {
        toast.error(err instanceof Error ? err.message : 'Unable to export all filtered call records.');
      }
    } finally {
      if (exportAbortRef.current === controller) {
        exportAbortRef.current = null;
      }
      if (mountedRef.current) {
        setExportingAll(false);
        setExportProgress(null);
      }
    }
  }

  async function handleCopyFormat(fmt: 'csv' | 'tsv' | 'json') {
    if (calls.length === 0) return;
    let payload = '';
    if (fmt === 'json') {
      payload = JSON.stringify(calls, null, 2);
    } else {
      const { header, rows } = buildExportRows(calls);
      const sep = fmt === 'tsv' ? '\t' : ',';
      payload = [header, ...rows]
        .map((r) => r.map((cell) => (fmt === 'csv' ? escapeCsvCell(cell) : escapeTsvCell(cell))).join(sep))
        .join('\r\n');
    }
    try {
      await navigator.clipboard.writeText(payload);
      toast.success(`Copied ${calls.length} rows as ${fmt.toUpperCase()} to clipboard.`);
    } catch {
      toast.error('Clipboard write unavailable in this context.');
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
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
    departmentId !== null || billingPeriodId !== null || overrideSiteId !== null || reportType !== '' || trunkKey !== '' ||
    pbxId !== undefined || employeeId !== undefined || extensionNumber !== undefined;

  const secondaryFilterCount =
    (destType !== 'ALL' ? 1 : 0) +
    (outcome !== 'ALL' ? 1 : 0) +
    (billingStatus !== 'ALL' ? 1 : 0) +
    (startDate || endDate ? 1 : 0) +
    (minDur !== '' ? 1 : 0) +
    (repeatMin ? 1 : 0) +
    (afterHoursOnly ? 1 : 0) +
    (minBaseCostPhp || maxBaseCostPhp ? 1 : 0) +
    (minSubtotalPhp || maxSubtotalPhp ? 1 : 0) +
    (minTotalWithTaxPhp || maxTotalWithTaxPhp ? 1 : 0);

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
    Boolean(repeatMin) || afterHoursOnly;

  const activeChips: Array<{ id: string; label: string; onRemove: () => void }> = [];
  if (direction !== 'ALL') {
    activeChips.push({ id: 'dir', label: `Direction: ${callLabel(direction)}`, onRemove: () => setDirection('ALL') });
  }
  if (destType !== 'ALL') {
    activeChips.push({ id: 'dest', label: `Category: ${callLabel(destType)}`, onRemove: () => setDestType('ALL') });
  }
  if (outcome !== 'ALL') {
    activeChips.push({ id: 'outcome', label: `Outcome: ${outcome}`, onRemove: () => setOutcome('ALL') });
  }
  if (billingStatus !== 'ALL') {
    activeChips.push({ id: 'billing', label: `Billing: ${billingStatus}`, onRemove: () => setBillingStatus('ALL') });
  }
  if (startDate && endDate) {
    activeChips.push({
      id: 'dates',
      label: `${startDate} to ${endDate}`,
      onRemove: () => {
        setStartDate('');
        setEndDate('');
      },
    });
  } else if (startDate) {
    activeChips.push({ id: 'from', label: `From ${startDate}`, onRemove: () => setStartDate('') });
  } else if (endDate) {
    activeChips.push({ id: 'to', label: `Until ${endDate}`, onRemove: () => setEndDate('') });
  }
  if (minDur !== '') {
    activeChips.push({ id: 'minDur', label: `Min ${minDur}s`, onRemove: () => setMinDur('') });
  }
  if (search.trim()) {
    activeChips.push({ id: 'search', label: `Search: ${search.trim()}`, onRemove: () => setSearch('') });
  }
  if (repeatMin) {
    activeChips.push({ id: 'repeatMin', label: `Repeated destination · ${repeatMin}+ calls per PBX`, onRemove: () => setRepeatMin(undefined) });
  }
  if (afterHoursOnly) {
    activeChips.push({ id: 'afterHours', label: 'After hours', onRemove: () => setAfterHoursOnly(false) });
  }
  if (minBaseCostPhp || maxBaseCostPhp) {
    activeChips.push({
      id: 'baseCost',
      label: `Carrier ₱${minBaseCostPhp || '0'}–${maxBaseCostPhp || '∞'}`,
      onRemove: () => {
        setMinBaseCostPhp('');
        setMaxBaseCostPhp('');
      },
    });
  }
  if (minSubtotalPhp || maxSubtotalPhp) {
    activeChips.push({
      id: 'subtotal',
      label: `Subtotal ₱${minSubtotalPhp || '0'}–${maxSubtotalPhp || '∞'}`,
      onRemove: () => {
        setMinSubtotalPhp('');
        setMaxSubtotalPhp('');
      },
    });
  }
  if (minTotalWithTaxPhp || maxTotalWithTaxPhp) {
    activeChips.push({
      id: 'totalTax',
      label: `Incl. VAT ₱${minTotalWithTaxPhp || '0'}–${maxTotalWithTaxPhp || '∞'}`,
      onRemove: () => {
        setMinTotalWithTaxPhp('');
        setMaxTotalWithTaxPhp('');
      },
    });
  }

  function renderSortHeader(label: string, col: SortKey, alignRight = false) {
    const active = sortBy === col;
    return (
      <button
        type="button"
        onClick={() => handleSort(col)}
        className={`inline-flex items-center gap-1 font-medium hover:text-strong ${
          alignRight ? 'ml-auto' : ''
        }`}
      >
        <span>{label}</span>
        {active &&
          (sortDir === 'desc' ? (
            <ArrowDown className="w-3 h-3" aria-hidden="true" />
          ) : (
            <ArrowUp className="w-3 h-3" aria-hidden="true" />
          ))}
      </button>
    );
  }

  function getAriaSort(col: SortKey): 'ascending' | 'descending' | 'none' {
    if (sortBy !== col) return 'none';
    return sortDir === 'asc' ? 'ascending' : 'descending';
  }

  const focusMappedResults = useRef(false);
  const exceptionResultsRef = useRef<HTMLHeadingElement>(null);
  function filterExceptionGroup({ pbxId, extensionNumber }: UnknownExtensionSummaryItem) {
    setExceptionGroup({ pbxId, extensionNumber });
    exceptionResultsRef.current?.focus();
  }

  const pendingExceptions = loading || search !== debouncedSearch;
  useEffect(() => {
    if (!focusMappedResults.current || mapping || pendingExceptions) return;
    focusMappedResults.current = false;
    if (document.activeElement === document.body) exceptionResultsRef.current?.focus();
  }, [mapping, pendingExceptions]);
  const invalidZeroRange = Boolean(startDate && endDate && startDate > endDate);
  const hasExceptionFilters = Boolean(search || startDate || endDate || overrideSiteId);
  const scopeTotals = directionSummary[direction as keyof CallDirectionSummary] ?? EMPTY_BUCKET;
  const scopeTotalWithTax = scopeTotals.subscriberChargeCentavos + scopeTotals.taxCentavos;

  return (
    <div className="space-y-4">
      <PageHeader
        title="Call Records"
        description="Review calls and charges, map unknown identifiers or check for unused lines."
        actions={
          <>
            <button
              type="button"
              onClick={() => {
                if (viewMode === 'calls') loadCalls(page, pageSize);
                else if (isExceptionView) loadExceptions(unknownPage);
                else loadZeroUsage(zeroPage);
              }}
              disabled={loading}
              className="glass-btn-secondary p-2 shrink-0 disabled:opacity-60"
              title="Refresh active view"
              aria-label="Refresh active view"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            </button>

            <button
              type="button"
              aria-expanded={viewMode === 'calls' ? exportOpen : false}
              onClick={() => {
                if (viewMode === 'calls') setExportOpen((o) => !o);
              }}
              disabled={viewMode !== 'calls' || calls.length === 0 || loading || Boolean(errorMsg) || search !== debouncedSearch}
              title={viewMode !== 'calls' ? 'Export is available on All Calls' : undefined}
              className="glass-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Download className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Export</span>
            </button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <Tabs
          idPrefix="records-mode"
          ariaLabel="Call Records views"
          value={viewMode}
          onChange={(mode) => {
            if (mode !== 'unknown_extensions') setExceptionGroup(undefined);
            setViewMode(mode);
          }}
          items={[
            { id: 'calls', label: 'All Calls' },
            { id: 'unknown_extensions', label: 'Unknown Extensions' },
            { id: 'unknown_trunks', label: 'Unknown Trunks' },
            { id: 'unknown_account_codes', label: 'Unknown Account Codes' },
            { id: 'zero_usage', label: 'Zero Usage' },
          ]}
        />
        <WorkspaceFeedback error={errorMsg} errorAction={
          <button
            type="button"
            onClick={() => void (viewMode === 'calls' ? loadCalls(page, pageSize) : viewMode === 'zero_usage' ? loadZeroUsage(zeroPage) : loadExceptions(unknownPage))}
            className="glass-btn-secondary px-3 py-1 rounded-[9px] text-xs font-medium shrink-0"
          >
            Retry
          </button>
        } />
      </div>

      {viewMode !== 'calls' && (overrideSiteId !== null || (viewMode === 'zero_usage' && departmentId !== null)) && (
        <div className="glass-notice flex flex-wrap items-center gap-2 p-3 text-xs">
          {overrideSiteId !== null && <button type="button" className="glass-btn-secondary px-2 py-1"
            onClick={() => setOverrideSiteId(null)}>Clear site #{overrideSiteId}</button>}
          {viewMode === 'zero_usage' && departmentId !== null && (
            <button type="button" className="glass-btn-secondary px-2 py-1"
              onClick={() => { setDepartmentId(null); setDepartmentName(''); }}>
              Clear department {departmentId === 'unassigned' ? 'Unassigned' : departmentName || `#${departmentId}`}
            </button>
          )}
        </div>
      )}

      {hasDrillScope && viewMode === 'calls' && (
        <div className="glass-notice px-4 py-2.5 text-xs rounded-[14px] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-slate-800 dark:text-slate-200">
            <span className="font-semibold">Drill-through scope:</span>
            {reportType && <strong className="capitalize">{reportType.replaceAll('_', ' ')}</strong>}
            {scopeLabel && <span>{scopeLabel}</span>}
            {overrideSiteId && <span>Site #{overrideSiteId}</span>}
            {pbxId && <span>PBX #{pbxId}</span>}
            {extensionNumber !== undefined && <span>Extension {extensionNumber || 'System'}</span>}
            {employeeId && <span>{employeeId === 'unassigned' ? 'Unassigned employee' : `Employee #${employeeId}`}</span>}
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
            {primaryTrunkKey && <span>Primary route <strong>{primaryTrunkKey}</strong></span>}
            {trunkKey && (
              <span>
                {reportType === 'trunk_concurrency' ? 'Occupied trunk' : 'Trunk'} <strong>{trunkLabel || trunkKey}</strong>
              </span>
            )}
            {!loading && !errorMsg && (
              <span className="font-mono tabular-nums text-slate-600 dark:text-slate-400">
                · {total.toLocaleString()} calls · Carrier {formatPhp(scopeTotals.baseCostCentavos)} · Subtotal{' '}
                {formatPhp(scopeTotals.subscriberChargeCentavos)} · VAT {formatPhp(scopeTotals.taxCentavos)} · Incl. VAT{' '}
                {formatPhp(scopeTotalWithTax)}
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={handleClearScopeOnly}
            className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium whitespace-nowrap"
          >
            <X aria-hidden="true" className="w-3 h-3" />
            <span>Clear scope</span>
          </button>
        </div>
      )}

      {viewMode === 'calls' && exportOpen && (exportingAll || (!loading && !errorMsg && debouncedSearch === search && calls.length > 0)) && (
        <div className="glass-panel p-3.5 flex flex-wrap items-center justify-between gap-3 ui-notice-enter">
          <div className="text-xs text-muted tabular-nums">
            {exportingAll && exportProgress
              ? `Exporting ${exportProgress.fetched.toLocaleString()} of ${exportProgress.total.toLocaleString()} filtered records...`
              : `Export ${calls.length} row(s) on page ${page} or all ${total.toLocaleString()} filtered record(s):`}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {exportingAll ? (
              <button
                type="button"
                onClick={() => exportAbortRef.current?.abort()}
                className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium whitespace-nowrap text-rose-700 dark:text-rose-300"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
                <span>Cancel</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => handleCopyFormat('csv')}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyFormat('tsv')}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy Excel TSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleCopyFormat('json')}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium whitespace-nowrap"
                >
                  <Copy className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Copy JSON</span>
                </button>
                <button
                  type="button"
                  onClick={handleDownloadCsv}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Export this page</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportAllFiltered()}
                  disabled={total === 0}
                  className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold whitespace-nowrap disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Export all {total.toLocaleString()}</span>
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {viewMode === 'calls' && (
        <div
          id={getTabPanelId('records-mode', 'calls')}
          role="tabpanel"
          aria-labelledby={getTabId('records-mode', 'calls')}
          className="space-y-4"
        >
          {/* Call summary by direction */}
          {loading && !summaryLoaded ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 xl:gap-3.5">
              {[1, 2, 3, 4].map((n) => (
                <div key={n} className="glass-panel h-24 xl:h-36 animate-pulse" />
              ))}
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 xl:gap-3.5">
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
                    iconColor: 'text-purple-700 dark:text-purple-300',
                  },
                  {
                    key: 'PRIVATE_TRUNK',
                    label: 'Private Trunk Calls',
                    icon: Network,
                    iconColor: 'text-teal-700 dark:text-teal-300',
                  },
                ] as const
              ).map(({ key, label, icon: Icon, iconColor }) => {
                const summaryUnavailable = Boolean(errorMsg) && !summaryLoaded;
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
                    className={`glass-panel min-w-0 p-2.5 xl:p-4 text-left transition-all cursor-pointer ${
                      active
                        ? 'ring-2 ring-[var(--dashboard-accent)]/70 bg-white/85 dark:bg-slate-900/70'
                        : 'hover:bg-white/75 dark:hover:bg-white/[0.06]'
                    }`}
                  >
                    <div className="xl:hidden space-y-1 text-xs">
                      <div className="flex flex-wrap gap-1.5 items-center font-semibold text-strong">
                        <Icon aria-hidden="true" className={`hidden min-[440px]:block w-4 h-4 ${iconColor}`} />
                        {label.replace(' Calls', '')}
                      </div>
                      <div className="text-xl font-bold tabular-nums text-strong [overflow-wrap:anywhere]">
                        {summaryUnavailable ? '—' : bucket.count.toLocaleString()}
                      </div>
                      <div className="glass-track h-1 overflow-hidden rounded-full">
                        <div className="h-full bg-[var(--workspace-accent)]" style={{ width: `${summaryUnavailable ? 0 : answerRate}%` }} />
                      </div>
                      <div className="text-muted tabular-nums">
                        {summaryUnavailable ? 'Unavailable' : `${bucket.answeredCount} answered`}
                      </div>
                    </div>
                    <div className="hidden xl:block">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="w-7 h-7 rounded-lg bg-slate-900/5 dark:bg-white/10 flex items-center justify-center shrink-0">
                            <Icon className={`w-3.5 h-3.5 ${iconColor}`} />
                          </span>
                          <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">{label}</span>
                        </div>
                        <span className="text-[11px] font-medium tabular-nums text-slate-600 dark:text-slate-400 whitespace-nowrap">
                          {summaryUnavailable
                            ? 'Unavailable'
                            : active
                              ? `Filtered · ${sharePct}%`
                              : `${sharePct}% of total`}
                        </span>
                      </div>

                      <div className="mt-2.5 flex items-baseline justify-between gap-2">
                        <div className="flex items-baseline gap-1.5">
                          <span className="text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100">
                            {summaryUnavailable ? '—' : bucket.count.toLocaleString()}
                          </span>
                          {!summaryUnavailable && <span className="text-xs text-slate-500 dark:text-slate-400">calls</span>}
                        </div>
                        <span className="text-xs font-medium tabular-nums text-slate-600 dark:text-slate-300">
                          {summaryUnavailable ? '—' : `${bucket.answeredCount.toLocaleString()} answered (${answerRate}%)`}
                        </span>
                      </div>

                      <div className="mt-2.5 space-y-1" aria-hidden="true">
                        <div className="glass-track h-1.5 w-full flex">
                          <div
                            className="h-full rounded-l-full"
                            style={{
                              width: `${summaryUnavailable ? 0 : answerRate}%`,
                              background:
                                key === 'OUTBOUND'
                                  ? 'var(--dashboard-accent)'
                                  : key === 'INBOUND'
                                    ? '#0284c7'
                                    : '#4f46e5',
                            }}
                          />
                          {!summaryUnavailable && missedCount > 0 && bucket.count > 0 && (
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
                            {summaryUnavailable ? '—' : formatDuration(bucket.durationSec)}
                          </div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {summaryUnavailable ? 'Unavailable' : `Avg ${formatDuration(avgSec)}`}
                          </div>
                        </div>
                        <div className="text-right">
                          {key === 'OUTBOUND' || bucket.subscriberChargeCentavos > 0 ? (
                            <>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">Incl. VAT / Subtotal</div>
                              <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                                {summaryUnavailable ? '—' : formatPhp(bucket.subscriberChargeCentavos + bucket.taxCentavos)}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                                {summaryUnavailable ? 'Unavailable' : `Base ${formatPhp(bucket.baseCostCentavos)} · Sub ${formatPhp(bucket.subscriberChargeCentavos)}`}
                              </div>
                            </>
                          ) : (
                            <>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">Unanswered / Other</div>
                              <div className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                                {summaryUnavailable ? '—' : missedCount.toLocaleString()}
                              </div>
                              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                {summaryUnavailable ? 'Unavailable' : 'No PSTN toll charge'}
                              </div>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {/* Filter Bar */}
          <div className="glass-panel p-4 space-y-3">
            <div className="call-controls md:flex md:flex-wrap items-center md:gap-2.5">
              <select
                value={searchField}
                onChange={(e) => setSearchField(e.target.value as NonNullable<CallFilterPreset['searchField']>)}
                aria-label="Search field"
                className="glass-input md:px-2.5 py-1.5 text-xs"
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
                className="glass-input md:px-2.5 py-1.5 text-xs"
              >
                <option value="contains">Contains</option>
                <option value="starts">Starts with</option>
                <option value="ends">Ends with</option>
                <option value="exact">Exact</option>
              </select>

              <div className="relative flex-1 min-w-[200px] max-sm:basis-full max-sm:order-first">
                <Search className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3 top-2 pointer-events-none" aria-hidden="true" />
                <input
                  type="text"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      if (debouncedSearch !== search) {
                        setDebouncedSearch(search);
                      } else {
                        loadCalls(1, pageSize);
                      }
                    }
                  }}
                  aria-label="Search call records"
                  placeholder="Search calls, people or extensions"
                  className="glass-input w-full pl-9 pr-8 py-1.5 text-xs"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              <div className="glass-seg call-direction flex-wrap" role="group" aria-label="Call direction filter">
                {(
                  [
                    ['ALL', 'All', directionCounts.ALL],
                    ['OUTBOUND', 'Outbound', directionCounts.OUTBOUND],
                    ['INBOUND', 'Inbound', directionCounts.INBOUND],
                    ['INTERNAL', 'Internal', directionCounts.INTERNAL],
                    ['PRIVATE_TRUNK', 'Private Trunk', directionCounts.PRIVATE_TRUNK],
                  ] as const
                ).map(([d, label, count]) => (
                  <button
                    key={d}
                    type="button"
                    aria-pressed={direction === d}
                    onClick={() => setDirection(d)}
                    className="glass-seg-btn text-slate-700 dark:text-slate-300"
                  >
                    {label}{' '}
                    <span className="opacity-65 ml-1 tabular-nums">
                      {errorMsg && !summaryLoaded ? '—' : count}
                    </span>
                  </button>
                ))}
              </div>

              {(direction === 'TRANSIT' || direction === 'UNKNOWN') && (
                <button type="button" onClick={() => setDirection('ALL')} className="glass-btn-secondary p-2 text-xs">
                  {direction === 'TRANSIT' ? 'Transit' : 'Unknown direction'} · Clear
                </button>
              )}
              <button
                type="button"
                aria-expanded={filtersOpen}
                aria-controls="call-secondary-filters"
                onClick={() => setFiltersOpen((prev) => !prev)}
                className="glass-btn-secondary inline-flex items-center gap-1.5 md:px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0"
              >
                <Filter className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{secondaryFilterCount > 0 ? `Filters (${secondaryFilterCount})` : 'Filters'}</span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${filtersOpen ? 'rotate-180' : ''}`}
                  aria-hidden="true"
                />
              </button>
            </div>

            {filtersOpen && (
              <div id="call-secondary-filters" className="pt-3 border-t border-slate-200/60 dark:border-white/10 space-y-3">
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
                    <option value="UNKNOWN">Unknown</option>
                    <option value="INTERNAL">Internal</option>
                    <option value="PRIVATE_TRUNK">Private Trunk</option>
                    <option value="TRANSIT">Transit</option>
                    <option value="SPECIAL_SERVICE">Special service</option>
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
                    <option value="EXCLUDED">Excluded</option>
                    <option value="REVIEW_REQUIRED">Review required</option>
                  </select>

                  <div className="date-range flex items-center gap-1.5 text-xs text-muted">
                    <span>From</span>
                    <input
                      type="date"
                      value={startDate}
                      onChange={(e) => setStartDate(e.target.value)}
                      aria-label="Start date"
                      className="glass-input px-2 py-1 text-xs font-mono"
                    />
                    <span>To</span>
                    <input
                      type="date"
                      value={endDate}
                      onChange={(e) => setEndDate(e.target.value)}
                      aria-label="End date"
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

                  <label className="inline-flex items-center gap-1.5 text-xs text-muted cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={afterHoursOnly}
                      onChange={(e) => setAfterHoursOnly(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-600"
                    />
                    <span>After hours only</span>
                  </label>
                </div>

                {/* Independent Finance Amount Filters */}
                <div className="pt-2.5 border-t border-slate-200/60 dark:border-white/10 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[11px] font-medium text-muted whitespace-nowrap w-28 shrink-0">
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
                    <span className="text-muted">–</span>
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
                    <span className="text-[11px] font-medium text-muted whitespace-nowrap w-32 shrink-0">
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
                    <span className="text-muted">–</span>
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
                    <span className="text-[11px] font-medium text-muted whitespace-nowrap w-28 shrink-0">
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
                    <span className="text-muted">–</span>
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
            )}

            {activeChips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 text-xs" role="region" aria-label="Active filters">
                {activeChips.map((chip) => (
                  <button
                    key={chip.id}
                    type="button"
                    onClick={chip.onRemove}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[9px] border border-line bg-[var(--workspace-inset)] text-strong hover:border-[var(--workspace-accent-border)] transition-colors"
                    aria-label={`Remove filter ${chip.label}`}
                  >
                    <span className="tabular-nums">{chip.label}</span>
                    <X className="w-3 h-3 text-muted" aria-hidden="true" />
                  </button>
                ))}
                <button
                  type="button"
                  onClick={handleResetFilters}
                  className="ml-1 text-[var(--dashboard-accent)] font-medium hover:underline px-1.5 py-1"
                >
                  Clear all
                </button>
              </div>
            )}
          </div>

          {/* High-Density Data Table */}
          <div className="glass-panel overflow-hidden">
            <div className="px-4 py-2.5 border-b border-line flex flex-wrap items-center justify-between gap-2 text-xs">
              <span role="status" className="text-muted tabular-nums">
                {errorMsg && !summaryLoaded
                  ? 'Call count unavailable'
                  : `${total.toLocaleString()} logical call${total === 1 ? '' : 's'}`}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 text-muted">
                  <span>Rows</span>
                  <select
                    value={pageSize}
                    onChange={(e) => setPageSize(Number(e.target.value))}
                    aria-label="Rows per page"
                    className="glass-input px-2 py-1 text-xs tabular-nums"
                  >
                    <option value={25}>25</option>
                    <option value={50}>50</option>
                    <option value={100}>100</option>
                  </select>
                </label>
                <div className="hidden lg:block">
                  <SegmentedControl
                    ariaLabel="Table row density"
                    value={density}
                    onChange={setDensity}
                    items={[
                      { id: 'comfortable', label: 'Comfortable' },
                      { id: 'compact', label: 'Compact' },
                    ]}
                  />
                </div>
              </div>
              <div className="flex items-center gap-2 lg:hidden w-full">
                <label className="flex items-center gap-2 text-muted flex-1">
                  Sort by
                  <select aria-label="Sort calls by" className="glass-input flex-1 px-2 py-2" value={sortBy}
                    onChange={e => handleSort(e.target.value as SortKey)}>
                    <option value="started_at">Start time</option>
                    <option value="duration">Duration</option>
                    <option value="base_cost">Carrier cost</option>
                    <option value="charge">Subtotal</option>
                    <option value="total_with_tax">Total incl. VAT</option>
                  </select>
                </label>
                <button type="button" className="glass-btn-secondary inline-flex items-center gap-1 px-2 py-2"
                  aria-label={sortDir === 'desc' ? 'Desc. Sort ascending' : 'Asc. Sort descending'} onClick={() => handleSort(sortBy)}>
                  {sortDir === 'desc' ? <ArrowDown size={15} aria-hidden="true" /> : <ArrowUp size={15} aria-hidden="true" />}
                  {sortDir === 'desc' ? 'Desc' : 'Asc'}
                </button>
              </div>
            </div>

            {calls.length > 0 && (
              <ul className="lg:hidden divide-y divide-[var(--workspace-line)] text-xs" aria-label="Call records">
                {calls.map(c => (
                  <li key={c.id}>
                    <button type="button" onClick={() => setSelectedCallId(c.id)}
                      className="block w-full text-left px-4 py-3.5 space-y-1.5 hover:bg-[var(--workspace-hover)] [overflow-wrap:anywhere]"
                      aria-haspopup="dialog">
                      <span className="sr-only">Open call #{c.id}</span>
                      <span className="flex justify-between flex-wrap gap-1 text-muted tabular-nums">
                        <span>{formatTimestamp(c.started_at)}</span>
                        <span>{formatDuration(c.total_duration_sec)}</span>
                      </span>
                      <span className="flex flex-wrap items-center justify-between gap-1 font-semibold text-sm text-strong">
                        <span>{callingParty(c)} → {c.direction === 'OUTBOUND' ? c.normalized_number || c.dialed_digits || c.called_party : calledParty(c)}</span>
                        <span className="tabular-nums">
                          {c.billing_status === 'UNRATED' ? <span className="text-[var(--workspace-warning)]">Unrated</span> :
                            c.billing_status === 'FREE' ? 'Free' : formatPhp(c.subscriber_charge_centavos + c.tax_centavos)}
                        </span>
                      </span>
                      <span className="flex justify-between gap-2 items-center text-muted">
                        <span>{formatCallOwnerExtension(c)} · {callDirectionLabel(c).toLowerCase()} · {c.outcome.toLowerCase().replaceAll('_', ' ')}</span>
                        <ChevronRight aria-hidden="true" className="shrink-0" size={16} />
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div tabIndex={0} role="region" aria-label="Call records table" className={calls.length ? 'hidden lg:block overflow-x-auto' : 'overflow-x-auto'}>
              <table className={`w-full text-xs ${density === 'compact' ? 'calls-table-compact' : ''}`}>
                <caption className="sr-only">Call records</caption>
                <thead className="hidden lg:table-header-group glass-subsurface border-b text-slate-600 dark:text-slate-400">
                  <tr>
                    <th scope="col" aria-sort={getAriaSort('started_at')} className="text-left px-4 py-2.5">
                      {renderSortHeader('Started', 'started_at')}
                    </th>
                    <th scope="col" className="text-left px-4 py-2.5 font-medium">Controller / Owner</th>
                    <th scope="col" className="text-left px-4 py-2.5 font-medium">Calling → Called</th>
                    <th scope="col" className="text-left px-4 py-2.5 font-medium">Destination</th>
                    <th scope="col" className="text-left px-4 py-2.5 font-medium">Tariff / Rule</th>
                    <th scope="col" aria-sort={getAriaSort('duration')} className="text-right px-4 py-2.5">
                      {renderSortHeader('Duration', 'duration', true)}
                    </th>
                    <th scope="col" aria-sort={getAriaSort('base_cost')} className="text-right px-4 py-2.5">
                      {renderSortHeader('Carrier Cost', 'base_cost', true)}
                    </th>
                    <th scope="col" aria-sort={getAriaSort('charge')} className="text-right px-4 py-2.5">
                      {renderSortHeader('Subtotal', 'charge', true)}
                    </th>
                    <th scope="col" aria-sort={getAriaSort('total_with_tax')} className="text-right px-4 py-2.5">
                      {renderSortHeader('Total incl. VAT', 'total_with_tax', true)}
                    </th>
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
                      <td colSpan={9} className="px-4 py-8 text-center text-muted">
                        <div>{errorMsg ? 'Results unavailable.' : 'No call records matched your active filters.'}</div>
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
                    calls.map((c) => {
                      const ownerLabel = formatCallOwnerExtension(c);
                      const ownerFullTitle = c.department_name
                        ? `${ownerLabel} · ${c.department_name}`
                        : ownerLabel;
                      return (
                        <tr
                          key={c.id}
                          onClick={() => setSelectedCallId(c.id)}
                          className="hover:bg-white/45 dark:hover:bg-white/5 cursor-pointer transition-colors"
                        >
                          <td className="px-4 py-2.5 whitespace-nowrap">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSelectedCallId(c.id);
                              }}
                              className="font-mono tabular-nums text-strong hover:text-[var(--dashboard-accent)] text-left rounded focus-visible:outline-2"
                              aria-label={`Open call #${c.id} started ${formatTimestamp(c.started_at)}`}
                            >
                              {formatTimestamp(c.started_at)}
                            </button>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-strong truncate max-w-[210px]" title={c.pbx_name}>
                              {c.pbx_name}
                            </div>
                            <div
                              className="text-muted truncate max-w-[210px]"
                              title={ownerFullTitle}
                            >
                              <span className={c.employee_name ? 'font-medium text-strong' : 'font-mono'}>
                                {ownerLabel}
                              </span>
                              {c.department_name ? ` · ${c.department_name}` : ''}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 font-mono">
                            <div>
                              {formatPartyWithEmployee(callingParty(c), c.calling_employee_name)} →{' '}
                              {formatPartyWithEmployee(calledParty(c), c.called_employee_name)}
                            </div>
                            <div className="text-muted">
                              {c.leg_count > 1 ? `${c.leg_count} legs · Transfer` : c.call_identifier || 'Single leg'}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 font-mono">
                            <div>{c.normalized_number || c.dialed_digits || '—'}</div>
                            <div className="text-muted">
                              {c.trunk_group_name || c.trunk_identifier || 'Internal'} · {callCategory(c)}
                            </div>
                          </td>
                          <td className="px-4 py-2.5">
                            <div className="font-medium text-strong">
                              {c.matched_rule_name || c.billing_status}
                            </div>
                            <div
                              className={
                                c.billing_status === 'UNRATED'
                                  ? 'text-amber-700 dark:text-amber-400'
                                  : 'text-muted'
                              }
                            >
                              {c.rate_version_name || '—'} · {c.outcome}
                            </div>
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            {formatDuration(c.total_duration_sec)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-muted">
                            {formatPhp(c.base_cost_centavos)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-strong">
                            {formatPhp(c.subscriber_charge_centavos)}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                            <div className="font-semibold text-strong">
                              {formatPhp(c.subscriber_charge_centavos + c.tax_centavos)}
                            </div>
                            <div className="text-[11px] text-muted">
                              VAT {formatPhp(c.tax_centavos)}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-4 py-3 border-t border-line flex items-center justify-between text-xs text-muted">
              <span className="tabular-nums">
                {errorMsg && !summaryLoaded
                  ? 'Call records unavailable'
                  : `Showing ${calls.length} of ${total.toLocaleString()} logical calls · Page ${page} of ${totalPages}`}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={loading || page <= 1}
                  onClick={() => loadCalls(page - 1, pageSize)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Previous page"
                >
                  <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  disabled={loading || page >= totalPages}
                  onClick={() => loadCalls(page + 1, pageSize)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Next page"
                >
                  <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {mapping && (
        <ResolveDirectoryEntry target={mapping} onClose={() => setMapping(null)} onSaved={(message) => {
          focusMappedResults.current = true;
          setMapping(null);
          toast.success(message);
          void loadExceptions();
        }}/>
      )}

      {isExceptionView && (
        <div
          id={getTabPanelId('records-mode', viewMode)}
          role="tabpanel"
          aria-labelledby={getTabId('records-mode', viewMode)}
          className="space-y-4"
        >
          {/* Unknown Extensions Summary Cards */}
          {isExtensionView && !errorMsg && (
            <div aria-busy={pendingExceptions} className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 aria-busy:invisible">
              <div className="glass-panel p-4">
                <div className="flex items-center gap-2 text-xs text-slate-600 dark:text-slate-400">
                  <UserX aria-hidden="true" className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                  <span>Distinct calls</span>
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
          )}

          {/* Filter Bar */}
          <div className="glass-panel p-4 flex flex-wrap items-center gap-2.5 text-xs">
            {isExtensionView && (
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
            )}

            <div className="relative flex-1 min-w-[200px]">
              <Search aria-hidden="true" className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3 top-2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={isExtensionView ? 'Filter by extension, dialed party, or PBX...' : 'Search identifier, site or PBX…'}
                aria-label="Search unknown identifiers"
                className="glass-input w-full pl-9 pr-8 py-1.5 text-xs"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                  aria-label="Clear search"
                >
                  <X aria-hidden="true" className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="date-range grid w-full grid-cols-[auto_minmax(0,1fr)] sm:flex sm:w-auto items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <span>From</span>
              <input
                type="date" aria-label="From"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="glass-input px-2 py-1 text-xs font-mono"
              />
              <span>To</span>
              <input
                type="date" aria-label="To"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="glass-input px-2 py-1 text-xs font-mono"
              />
            </div>

            {isExtensionView && exceptionGroup && (
              <button type="button" onClick={() => setExceptionGroup(undefined)}
                className="glass-btn-secondary inline-flex items-center gap-1 px-2 py-1 [overflow-wrap:anywhere]"
                aria-label={`Clear extension ${exceptionGroup.extensionNumber} on PBX #${exceptionGroup.pbxId}`}>
                Extension {exceptionGroup.extensionNumber} · PBX #{exceptionGroup.pbxId}
                <X aria-hidden="true" className="size-3 shrink-0" />
              </button>
            )}
            {(hasExceptionFilters || (isExtensionView && (exceptionGroup || unknownExceptionType !== 'ALL'))) && (
              <button
                type="button"
                onClick={resetExceptionFilters}
                className="glass-btn-secondary px-3 py-1.5 text-xs font-medium whitespace-nowrap"
              >
                Reset
              </button>
            )}
          </div>

          {/* Extension Rollup Table */}
          {isExtensionView && !pendingExceptions && unknownByExtension.length > 0 && (
            <div className="glass-panel overflow-hidden">
              <div className="px-4 py-3 border-b border-slate-200/60 dark:border-white/10 flex flex-wrap items-center justify-between gap-1">
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Unattributed Extensions Summary
                </h2>
                <span className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                  {unknownByExtension.length === 50 ? 'Top 50' : unknownByExtension.length} extension {unknownByExtension.length === 1 ? 'group' : 'groups'} · Select an extension to filter
                </span>
              </div>
              <div tabIndex={0} role="region" aria-label="Unattributed extensions summary table" className="overflow-x-auto max-h-60">
                <table className="w-full text-xs">
                  <thead className="glass-subsurface border-b text-slate-600 dark:text-slate-400 sticky top-0">
                    <tr>
                      <th className="text-left px-4 py-2 font-medium">Extension</th>
                      <th className="text-left px-4 py-2 font-medium">Site / PBX</th>
                      <th className="text-left px-4 py-2 font-medium">Exception Reason</th>
                      <th className="text-right px-4 py-2 font-medium">Calls</th>
                      <th className="text-right px-4 py-2 font-medium">Talk Time</th>
                      <th className="text-right px-4 py-2 font-medium">Incl. VAT</th>
                      <th className="text-right px-4 py-2 font-medium">Last Seen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/50 dark:divide-white/10">
                    {unknownByExtension.map((grp) => (
                      <tr
                        key={`${grp.pbxId}-${grp.extensionNumber}-${grp.exceptionCode}`}
                        onClick={() => filterExceptionGroup(grp)}
                        className="hover:bg-white/45 dark:hover:bg-white/5 cursor-pointer transition-colors"
                      >
                        <td className="px-4 py-2 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          <button type="button" className="underline underline-offset-2 rounded focus-visible:outline-2"
                            aria-label={`Filter extension ${grp.extensionNumber} on ${grp.pbxName}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              filterExceptionGroup(grp);
                            }}>
                            {grp.extensionNumber}
                          </button>
                          {canEditOrganization && (
                            <button type="button" aria-haspopup="dialog" aria-label={`Assign extension ${grp.extensionNumber} on ${grp.pbxName}`}
                              disabled={loading} className="glass-btn-secondary ml-2 px-2 py-1 font-sans"
                              onClick={(e) => {
                                e.stopPropagation();
                                setMapping({ kind: 'extension', ...grp, identifier: grp.extensionNumber });
                              }}>Assign</button>
                          )}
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
                          {formatPhp(grp.subscriberChargeCentavos + grp.taxCentavos)}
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
            {!isExtensionView ? (
              <div tabIndex={0} role="region" aria-label={isTrunkView ? 'Unmapped trunks table' : 'Unmapped account codes table'} className="overflow-x-auto">
                <h2 ref={exceptionResultsRef} tabIndex={-1} className="px-4 py-3 text-sm font-semibold scroll-mt-24">{isTrunkView ? 'Unmapped trunks by PBX' : 'Unmapped account codes'}</h2>
                <table className="w-full text-xs whitespace-nowrap text-left">
                  <thead className="glass-subsurface text-muted"><tr>
                    <th className="p-3">{isTrunkView ? 'Trunk' : 'Account code'}</th>
                    {isTrunkView && <th className="p-3">Site / PBX</th>}
                    <th className="p-3 text-right">Calls</th>
                    <th className="p-3">First seen</th>
                    <th className="p-3">Last seen</th>
                    {canMap && <th className="p-3 text-right">Organization</th>}
                  </tr></thead>
                  <tbody className="divide-y divide-[var(--glass-line)]">
                    {pendingExceptions || !unknownIdentifiers.length ? (
                      <tr><td colSpan={4 + Number(isTrunkView) + Number(canMap)} className="text-center p-6 text-muted">
                        {pendingExceptions ? 'Loading…' : errorMsg ? 'Data unavailable' : 'No unknown identifiers in this range.'}
                      </td></tr>
                    ) : unknownIdentifiers.map((row) => (
                      <tr key={row.pbxId + ':' + row.identifier}>
                        <td className="p-3 font-mono font-semibold">{row.identifier}</td>
                        {isTrunkView && <td className="p-3">{row.siteName} · {row.pbxName}</td>}
                        <td className="p-3 text-right tabular-nums">{row.callCount.toLocaleString()}</td>
                        <td className="p-3">{formatTimestamp(row.firstSeenAt)}</td>
                        <td className="p-3">{formatTimestamp(row.lastSeenAt)}</td>
                        {canMap && <td className="p-3 text-right">
                          <button type="button" className="glass-btn-secondary px-3 py-1.5"
                            aria-haspopup="dialog"
                            aria-label={`Add to Organization · ${isTrunkView ? 'trunk' : 'account code'} ${row.identifier}${row.pbxName ? ' on ' + row.pbxName : ''}`}
                            onClick={() => setMapping(isTrunkView
                              ? { kind: 'trunk', identifier: row.identifier, pbxId: row.pbxId!, pbxName: row.pbxName! }
                              : { kind: 'account code', identifier: row.identifier })}>
                            Add to Organization
                          </button>
                        </td>}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : <>
            <div className="px-4 py-3 border-b border-slate-200/60 dark:border-white/10 flex flex-wrap items-center justify-between gap-1">
              <h2 ref={exceptionResultsRef} tabIndex={-1} className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Calls from Unknown or Unassigned Extensions
              </h2>
              <span className="text-xs text-slate-500 dark:text-slate-400">
                Select a start time to inspect the call and rating trace
              </span>
            </div>
            <div tabIndex={0} role="region" aria-label="Calls from unknown or unassigned extensions table" className="overflow-x-auto">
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
                  {pendingExceptions ? (
                    [1, 2, 3, 4].map((n) => (
                      <tr key={n}>
                        <td colSpan={7} className="px-4 py-3">
                          <div className="h-5 rounded-lg bg-slate-200/60 dark:bg-white/10 animate-pulse" />
                        </td>
                      </tr>
                    ))
                  ) : unknownCalls.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                        {errorMsg ? 'Extension data unavailable.' : 'No extension exceptions match the current filters.'}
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
                          <button type="button" className="underline underline-offset-2 rounded focus-visible:outline-2"
                            aria-label={`Open call #${c.id} for extension ${c.resolved_extension} started ${formatTimestamp(c.started_at)}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              setSelectedCallId(c.id);
                            }}>
                            {formatTimestamp(c.started_at)}
                          </button>
                        </td>
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          {c.resolved_extension}
                          {canEditOrganization && (
                            <button type="button" aria-haspopup="dialog" aria-label={`Assign extension ${c.resolved_extension} on ${c.pbx_name}`}
                              disabled={loading} className="glass-btn-secondary ml-2 px-2 py-1 font-sans"
                              onClick={(e) => {
                                e.stopPropagation();
                                setMapping({ kind: 'extension', pbxId: c.pbx_id, siteId: c.site_id, pbxName: c.pbx_name,
                                  identifier: c.resolved_extension, firstSeenAt: c.started_at });
                              }}>Assign</button>
                          )}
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
                            {callCategory(c)}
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
            </>}
            <div aria-busy={pendingExceptions} className={errorMsg ? 'hidden' : "aria-busy:invisible px-4 py-3 border-t border-slate-200/60 dark:border-white/10 flex flex-wrap gap-2 items-center justify-between text-xs text-slate-600 dark:text-slate-400"}>
              <span className="tabular-nums">
                Showing {isExtensionView ? unknownCalls.length : unknownIdentifiers.length} of {unknownTotal.toLocaleString()} {isExtensionView ? 'extension exception' : 'identifier'}{unknownTotal === 1 ? '' : 's'} · Page {unknownPage} of {unknownTotalPages}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={unknownPage <= 1}
                  onClick={() => loadExceptions(unknownPage - 1)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Previous exception page"
                >
                  <ChevronLeft aria-hidden="true" className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={unknownPage >= unknownTotalPages}
                  onClick={() => loadExceptions(unknownPage + 1)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Next exception page"
                >
                  <ChevronRight aria-hidden="true" className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {viewMode === 'zero_usage' && (
        <div
          id={getTabPanelId('records-mode', 'zero_usage')}
          role="tabpanel"
          aria-labelledby={getTabId('records-mode', 'zero_usage')}
          className="space-y-4"
        >
          {/* Zero Usage Summary Cards */}
          {!errorMsg && <div aria-busy={pendingExceptions} className="grid grid-cols-2 lg:grid-cols-5 gap-3.5 aria-busy:invisible">
            <div className="glass-panel p-4">
              <div className="text-xs text-slate-600 dark:text-slate-400">Assigned Inventory</div>
              <div className="text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100 mt-1.5">
                {zeroSummary.totalAssignedInventory.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                Matching extensions
              </div>
            </div>
            <div className="glass-panel p-4">
              <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                <PhoneOff aria-hidden="true" className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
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
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">No detected gap</div>
            </div>
            <div className="glass-panel p-4">
              <div className="flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
                <AlertTriangle aria-hidden="true" className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                <span>Collection Gap Silence</span>
              </div>
              <div className="text-2xl font-bold font-display tabular-nums text-amber-700 dark:text-amber-300 mt-1.5">
                {zeroSummary.collectionGapCount.toLocaleString()}
              </div>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">Check PBX collection</div>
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
          </div>}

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
              <Search aria-hidden="true" className="w-4 h-4 text-slate-500 dark:text-slate-400 absolute left-3 top-2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                aria-label="Search assigned extensions"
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
                  <X aria-hidden="true" className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="date-range grid w-full grid-cols-[auto_minmax(0,1fr)] sm:flex sm:w-auto items-center gap-1.5 text-slate-600 dark:text-slate-400">
              <span>From</span>
              <input
                type="date"
                aria-label="Zero usage start date"
                value={startDate}
                aria-invalid={invalidZeroRange}
                aria-describedby="zero-period"
                onChange={(e) => setStartDate(e.target.value)}
                className="glass-input px-2 py-1 text-xs font-mono"
              />
              <span>To</span>
              <input
                type="date"
                aria-label="Zero usage end date"
                value={endDate}
                aria-invalid={invalidZeroRange}
                aria-describedby="zero-period"
                onChange={(e) => setEndDate(e.target.value)}
                className="glass-input px-2 py-1 text-xs font-mono"
              />
            </div>

            {(hasExceptionFilters || departmentId !== null || zeroSilenceFilter !== 'ALL') && (
              <button
                type="button"
                onClick={resetExceptionFilters}
                className="glass-btn-secondary px-3 py-1.5 text-xs font-medium whitespace-nowrap"
              >
                Reset
              </button>
            )}
            <div id="zero-period" role="status" className="basis-full text-xs app-muted tabular-nums">
              {invalidZeroRange ? 'Start date must be on or before end date.'
                : pendingExceptions ? 'Updating inventory…'
                : errorMsg ? 'Period unavailable.'
                : zeroPeriod.start && `Applied period · ${zeroPeriod.start} to ${zeroPeriod.end}`}
            </div>
          </div>

          {/* Site Collection Gap Audit Strip */}
          {!errorMsg && zeroSiteGaps.length > 0 && (
            <div aria-busy={pendingExceptions} className="glass-panel overflow-hidden [overflow-wrap:anywhere] aria-busy:invisible">
              <div className="px-4 py-3 border-b border-slate-200/60 dark:border-white/10 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                    Site Collection Health & Gap Flags
                  </h2>
                  <p className="text-xs text-slate-600 dark:text-slate-400">
                    Call counts follow your access and department filters. Collector health considers all traffic on each included PBX.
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
                        {sg.callsInPeriod.toLocaleString()} calls in scope · {sg.connectedPbxCount}/{sg.pbxCount} PBX connected
                        {sg.lastRecordAt ? ` · Last record ${formatServerTime(sg.lastRecordAt)}` : ' · No records received'}
                      </div>
                    </div>
                    <div className="min-w-0 sm:text-right">
                      {sg.hasCollectionGap ? (
                        <div className="text-amber-700 dark:text-amber-300 font-medium">
                          Collection gap · {sg.gapReasons.join(' · ')}
                        </div>
                      ) : (
                        <div className="text-emerald-700 dark:text-emerald-400 font-medium">
                          No collection gap detected
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Assigned Inventory Zero Usage Table */}
          <div className="@container glass-panel overflow-hidden [overflow-wrap:anywhere]">
            <div tabIndex={0} role="region" aria-label="Zero usage inventory table" className="overflow-x-auto">
              <table aria-label="Zero usage inventory" className="w-full text-xs @max-[940px]:block">
                <thead className="@max-[940px]:sr-only glass-subsurface border-b text-slate-600 dark:text-slate-400">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-medium">Extension</th>
                    <th className="text-left px-4 py-2.5 font-medium">Assigned Employee</th>
                    <th className="text-left px-4 py-2.5 font-medium">Department</th>
                    <th className="text-left px-4 py-2.5 font-medium">Site / PBX</th>
                    <th className="text-left px-4 py-2.5 font-medium">Assignment Window</th>
                    <th className="text-left px-4 py-2.5 font-medium">Last Call on Assignment</th>
                    <th className="text-left px-4 py-2.5 font-medium">Diagnosis</th>
                  </tr>
                </thead>
                <tbody className="@max-[940px]:block divide-y divide-slate-200/50 dark:divide-white/10">
                  {pendingExceptions ? (
                    [1, 2, 3, 4].map((n) => (
                      <tr key={n}>
                        <td colSpan={7} className="px-4 py-3">
                          <div className="h-5 rounded-lg bg-slate-200/60 dark:bg-white/10 animate-pulse" />
                        </td>
                      </tr>
                    ))
                  ) : zeroRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                        {errorMsg ? 'Inventory unavailable.' : zeroSummary.totalAssignedInventory === 0
                          ? 'No assigned extensions match the selected period and filters.'
                          : zeroSummary.zeroUsageCount > 0
                            ? 'No extensions match this silence classification.'
                            : `All matching extensions recorded activity from ${zeroPeriod.start} to ${zeroPeriod.end}.`}
                      </td>
                    </tr>
                  ) : (
                    zeroRows.map((row) => (
                      <tr key={row.extensionId} className="hover:bg-white/45 dark:hover:bg-white/5 @max-[940px]:grid @max-[940px]:grid-cols-2 @max-[940px]:gap-2 @max-[940px]:p-4 @max-[940px]:[&>td]:p-0 @max-[940px]:[&>td:last-child]:col-span-2">
                        <td className="px-4 py-2.5 font-mono font-semibold text-slate-900 dark:text-slate-100">
                          <span className="hidden @max-[940px]:block app-muted font-sans font-normal text-[11px]">Extension</span>{row.extensionNumber}
                          {row.extensionLabel && (
                            <div className="font-sans font-normal text-[11px] text-slate-500 dark:text-slate-400">
                              {row.extensionLabel}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="hidden @max-[940px]:block app-muted font-sans font-normal text-[11px]">Employee</span><div className="font-medium text-slate-900 dark:text-slate-100">{row.employeeName}</div>
                          <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {row.employeeCode}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300"><span className="hidden @max-[940px]:block app-muted font-sans font-normal text-[11px]">Department</span>{row.departmentName}</td>
                        <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300">
                          <span className="hidden @max-[940px]:block app-muted font-sans font-normal text-[11px]">Site / PBX</span><div>{row.siteName}</div>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">{row.pbxName}</div>
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          <span className="hidden @max-[940px]:block app-muted font-sans font-normal text-[11px]">Assigned</span>{row.effectiveFrom} → {row.effectiveTo || 'Present'}
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600 dark:text-slate-400">
                          <span className="hidden @max-[940px]:block app-muted font-sans font-normal text-[11px]">Last call on assignment</span>{row.lastCallAt ? formatTimestamp(row.lastCallAt) : 'None by period end'}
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
                                No gap detected on this PBX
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
            <div aria-busy={pendingExceptions} className={errorMsg ? 'hidden' : "aria-busy:invisible px-4 py-3 border-t border-slate-200/60 dark:border-white/10 flex flex-wrap gap-2 items-center justify-between text-xs text-slate-600 dark:text-slate-400"}>
              <span className="tabular-nums">
                Showing {zeroRows.length} of {zeroTotal.toLocaleString()} zero-usage extensions · Page {zeroPage} of {zeroTotalPages}
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={zeroPage <= 1}
                  onClick={() => loadZeroUsage(zeroPage - 1)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Previous zero usage page"
                >
                  <ChevronLeft aria-hidden="true" className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  disabled={zeroPage >= zeroTotalPages}
                  onClick={() => loadZeroUsage(zeroPage + 1)}
                  className="glass-btn-secondary p-1.5 disabled:opacity-40"
                  aria-label="Next zero usage page"
                >
                  <ChevronRight aria-hidden="true" className="w-3.5 h-3.5" />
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
