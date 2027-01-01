import { IMPORT_LIMIT, uploadLimitMessage } from '../lib/upload-limits.ts';
import {
  AlertTriangle,
  Check,
  Download,
  FileSpreadsheet,
  Lock,
  RefreshCw,
  Search,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import './carrier-reconciliation.css';
import { useUnsavedChanges } from '../lib/unsavedChanges.tsx';
import { Modal } from './ui/Modal.tsx';
import { ApiError, apiDownload, apiFetch, formatDuration, formatPhp, formatTimestamp } from '../lib/api.ts';

export interface CarrierInvoiceSummary {
  revision?: string;
  billingPeriodId: number;
  invoiceCount: number;
  skippedCount: number;
  unknownSkippedBatches: number;
  unreviewedCalls: number;
  changedItems: number;
  matchedCount: number;
  varianceCount: number;
  carrierOnlyCount: number;
  smdrOnlyCount: number;
  openDiscrepancyCount: number;
  disputedCount: number;
  resolvedCount: number;
  carrierTotalCentavos: number;
  smdrTotalCentavos: number;
  varianceTotalCentavos: number;
  unreconciledPeriod: boolean;
}

export function invoiceCoverageWarning(summary: CarrierInvoiceSummary) {
  const { skippedCount, unknownSkippedBatches, unreviewedCalls, changedItems } = summary;
  return [
    unreviewedCalls && `${unreviewedCalls.toLocaleString()} ${unreviewedCalls === 1 ? 'call is' : 'calls are'} missing from reconciliation.`,
    changedItems && `${changedItems.toLocaleString()} reviewed ${changedItems === 1 ? 'item has' : 'items have'} changed or unverifiable call data.`,
    (unreviewedCalls || changedItems) && 'Re-run matching before locking to update the totals.',
    skippedCount && `${skippedCount.toLocaleString()} CSV ${skippedCount === 1 ? 'row was' : 'rows were'} skipped and excluded from this period’s totals.`,
    unknownSkippedBatches && `Skipped row counts are unavailable for ${unknownSkippedBatches} older ${unknownSkippedBatches === 1 ? 'invoice' : 'invoices'}.`,
  ].filter(Boolean).join(' ');
}

interface CarrierInvoice {
  id: number;
  billing_period_id: number;
  provider_name: string;
  invoice_number: string;
  invoice_date: string | null;
  source_filename: string;
  time_tolerance_sec: number;
  duration_tolerance_sec: number;
  amount_tolerance_centavos: number;
  total_lines: number;
  skipped_lines: number | null;
  review_version: number;
  matched_count: number;
  variance_count: number;
  carrier_only_count: number;
  smdr_only_count: number;
  carrier_total_centavos: number;
  smdr_total_centavos: number;
  variance_total_centavos: number;
  status: string;
  uploaded_by: string;
  created_at: string;
  reconciled_at: string;
  open_discrepancy_count?: number;
  disputed_count?: number;
  resolved_count?: number;
}

interface ReconciliationItem {
  evidence_stale: number;
  reviewRevision: string;
  id: number;
  invoice_id: number;
  invoice_line_id: number | null;
  logical_call_id: number | null;
  match_status: 'matched' | 'variance' | 'carrier_only' | 'smdr_only';
  time_delta_sec: number | null;
  duration_delta_sec: number | null;
  carrier_charge_centavos: number;
  smdr_base_cost_centavos: number;
  amount_delta_centavos: number;
  match_reason: string;
  resolution_status: 'open' | 'accepted' | 'disputed' | 'resolved';
  resolution_note: string;
  resolved_by: string | null;
  resolved_at: string | null;
  carrier_line_number: number | null;
  carrier_started_at: string | null;
  carrier_called_number: string | null;
  carrier_calling_number: string | null;
  carrier_trunk: string | null;
  carrier_call_type: string | null;
  carrier_ref: string | null;
  carrier_duration_sec: number | null;
  smdr_started_at: string | null;
  smdr_called_number: string | null;
  smdr_dialed_digits: string | null;
  smdr_extension: string | null;
  smdr_call_type: string | null;
  smdr_billing_status: string | null;
  smdr_trunk: string | null;
  smdr_duration_sec: number | null;
  smdr_employee_name: string | null;
  smdr_department_name: string | null;
}

interface CsvPreviewResponse {
  filename: string;
  headers: string[];
  sampleRows: string[][];
  totalRows: number;
  suggestedMapping: {
    startedAtColumn?: string;
    dateColumn?: string;
    timeColumn?: string;
    calledNumberColumn?: string;
    durationColumn?: string;
    chargeColumn?: string;
    callingNumberColumn?: string;
    trunkColumn?: string;
    callTypeColumn?: string;
    externalRefColumn?: string;
    durationUnit?: 'auto' | 'seconds' | 'minutes';
    dateOrder?: 'auto' | 'mdy' | 'dmy';
  };
}

interface CarrierReconciliationPanelProps {
  periodId: number;
  periodCode: string;
  periodLabel: string;
  periodLocked: boolean;
  canEdit: boolean;
  refreshKey: number;
  onSummaryChange?: (summary: CarrierInvoiceSummary | null) => void;
}

const MATCH_FILTER_LABELS: Array<{ key: string; label: string }> = [
  { key: 'discrepancies', label: 'Discrepancies' },
  { key: 'all', label: 'All' },
  { key: 'variance', label: 'Variance' },
  { key: 'carrier_only', label: 'Carrier only' },
  { key: 'smdr_only', label: 'SMDR only' },
  { key: 'matched', label: 'Matched' },
];

const MATCH_STATUS_LABEL: Record<ReconciliationItem['match_status'], string> = {
  matched: 'Matched',
  variance: 'Variance',
  carrier_only: 'Carrier only',
  smdr_only: 'SMDR only',
};

const MATCH_STATUS_CLASS: Record<ReconciliationItem['match_status'], string> = {
  matched: 'text-emerald-700 dark:text-emerald-400',
  variance: 'text-amber-700 dark:text-amber-300',
  carrier_only: 'text-red-700 dark:text-red-300',
  smdr_only: 'text-sky-700 dark:text-sky-300',
};

const RESOLUTION_STATUS_CLASS: Record<ReconciliationItem['resolution_status'], string> = {
  open: 'text-slate-600 dark:text-slate-400',
  accepted: 'text-emerald-700 dark:text-emerald-400',
  disputed: 'text-red-700 dark:text-red-300',
  resolved: 'text-slate-700 dark:text-slate-200',
};

function formatSignedCentavos(centavos: number): string {
  const sign = centavos > 0 ? '+' : centavos < 0 ? '-' : '';
  return `${sign}${formatPhp(Math.abs(centavos))}`;
}

function formatEmployeeLabel(name: string | null, ext: string | null): string {
  if (name && ext) return `${name} (${ext})`;
  return name || ext || '—';
}

export function CarrierReconciliationPanel({
  periodId,
  periodCode,
  periodLabel,
  periodLocked,
  canEdit,
  refreshKey,
  onSummaryChange,
}: CarrierReconciliationPanelProps) {
  const canMutate = canEdit && !periodLocked;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const onSummaryChangeRef = useRef(onSummaryChange);
  onSummaryChangeRef.current = onSummaryChange;
  const summaryRequest = useRef(0);
  const summaryAbort = useRef<AbortController | null>(null);
  const previewAbort = useRef<AbortController | null>(null);
  const queueRef = useRef<HTMLDivElement>(null);
  const itemRequest = useRef(0);
  const focusAfterReview = useRef<number | 'queue' | null>(null);
  const [loadedRefreshKey, setLoadedRefreshKey] = useState<number>();
  const refreshPending = loadedRefreshKey !== refreshKey;
  const itemAbort = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const activePeriodRef = useRef(periodId);
  activePeriodRef.current = periodId;
  const isCurrentPeriod = (requestPeriod: number) => mountedRef.current && activePeriodRef.current === requestPeriod;

  const [summary, setSummary] = useState<CarrierInvoiceSummary | null>(null);
  const [invoices, setInvoices] = useState<CarrierInvoice[]>([]);
  const [selectedInvoiceId, setSelectedInvoiceId] = useState<number | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);

  // Review queue state
  const [items, setItems] = useState<ReconciliationItem[]>([]);
  const [itemsTotal, setItemsTotal] = useState(0);
  const [loadingItems, setLoadingItems] = useState(false);
  const [matchFilter, setMatchFilter] = useState('discrepancies');
  const [resolutionFilter, setResolutionFilter] = useState('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [page, setPage] = useState(1);
  const pageSize = 25;
  const [summaryError, setSummaryError] = useState('');
  const [itemsError, setItemsError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [staleQueue, setStaleQueue] = useState(false);

  // Messages
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Inline upload & mapping flow
  const [showUpload, setShowUpload] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [csvPreview, setCsvPreview] = useState<CsvPreviewResponse | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [submittingUpload, setSubmittingUpload] = useState(false);

  const [providerName, setProviderName] = useState('');
  const [manualNumber, setManualNumber] = useState<string | null>(null);
  const invoiceNumber = manualNumber ?? uploadFile?.name.replace(/\.[^.]+$/, '').replace(/_+/g, '-').slice(0, 40) ?? '';
  const [invoiceDate, setInvoiceDate] = useState('');
  const [timestampMode, setTimestampMode] = useState<'combined' | 'split'>('combined');
  const [startedAtColumn, setStartedAtColumn] = useState('');
  const [dateColumn, setDateColumn] = useState('');
  const [timeColumn, setTimeColumn] = useState('');
  const [calledNumberColumn, setCalledNumberColumn] = useState('');
  const [durationColumn, setDurationColumn] = useState('');
  const [chargeColumn, setChargeColumn] = useState('');
  const [callingNumberColumn, setCallingNumberColumn] = useState('');
  const [trunkColumn, setTrunkColumn] = useState('');
  const [callTypeColumn, setCallTypeColumn] = useState('');
  const [externalRefColumn, setExternalRefColumn] = useState('');
  const [durationUnit, setDurationUnit] = useState<'auto' | 'seconds' | 'minutes'>('auto');
  const [dateOrder, setDateOrder] = useState<'auto' | 'mdy' | 'dmy'>('auto');
  const [timeTolSec, setTimeTolSec] = useState('120');
  const [durTolSec, setDurTolSec] = useState('10');
  const [amtTolPhp, setAmtTolPhp] = useState('0.50');

  // Re-run tolerances panel
  const [showRerun, setShowRerun] = useState(false);
  const [rerunTimeTol, setRerunTimeTol] = useState('120');
  const [rerunDurTol, setRerunDurTol] = useState('10');
  const [rerunAmtTol, setRerunAmtTol] = useState('0.50');
  const [rerunning, setRerunning] = useState(false);

  // Delete confirm
  const [deleteTarget, setDeleteTarget] = useState<CarrierInvoice | null>(null);
  const [deletingInvoiceId, setDeletingInvoiceId] = useState<number | null>(null);

  // Inline item review editor
  const [editingItemId, setEditingItemId] = useState<number | null>(null);
  const [editStatus, setEditStatus] = useState<ReconciliationItem['resolution_status']>('resolved');
  const [editNote, setEditNote] = useState('');
  const [savingItem, setSavingItem] = useState(false);

  // Bulk resolve selection
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [bulkStatus, setBulkStatus] = useState<ReconciliationItem['resolution_status']>('accepted');
  const [bulkNote, setBulkNote] = useState('');
  const [bulkSaving, setBulkSaving] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const writing = savingItem || bulkSaving || rerunning || submittingUpload || deletingInvoiceId !== null;
  const reviewing = canMutate && (editingItemId !== null || selectedIds.length > 0);
  const busy = writing || loadingSummary;
  const freezeQueue = busy || reviewing || exporting;
  const hasDraft = Boolean(uploadFile || providerName || manualNumber || invoiceDate || reviewing);
  useUnsavedChanges(canMutate && hasDraft, 'carrier-review');

  useEffect(() => {
    if (!selectedIds.length) {
      setBulkNote('');
      if (editingItemId === null) setReviewError('');
    }
  }, [selectedIds.length, editingItemId]);

  const selectedInvoice = invoices.find((inv) => inv.id === selectedInvoiceId) ?? invoices[0] ?? null;

  const reviewQuery = new URLSearchParams({
    matchStatus: matchFilter, resolutionStatus: resolutionFilter, search: searchTerm.trim(),
    expectedVersion: String(selectedInvoice?.review_version ?? 0),
  }).toString();

  function focusQueue() {
    queueRef.current?.focus({ preventScroll: true });
    queueRef.current?.scrollIntoView({ block: 'start' });
  }

  function goToPage(nextPage: number) {
    focusQueue();
    setPage(nextPage);
  }

  const loadSummary = useCallback(async () => {
    summaryAbort.current?.abort();
    const controller = new AbortController();
    summaryAbort.current = controller;
    const request = ++summaryRequest.current;
    setLoadedRefreshKey(refreshKey);
    setLoadingSummary(true);
    setSummaryError('');
    try {
      const res = await apiFetch<{ summary: CarrierInvoiceSummary; invoices: CarrierInvoice[] }>(
        `/api/v1/accounting/reconciliation/summary?periodId=${periodId}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted || request !== summaryRequest.current) return;
      setSummary(res.summary);
      setInvoices(res.invoices);

      setSelectedInvoiceId((prev) => {
        if (prev && res.invoices.some((i) => i.id === prev)) return prev;
        return res.invoices[0]?.id ?? null;
      });
    } catch (err) {
      if (controller.signal.aborted || request !== summaryRequest.current) return;
      focusAfterReview.current = null;
      setInvoices([]);
      setSummaryError(err instanceof Error ? err.message : 'Failed to load carrier reconciliation summary.');
      setSummary(null);
    } finally {
      if (!controller.signal.aborted && request === summaryRequest.current) setLoadingSummary(false);
    }
  }, [periodId, refreshKey]);

  useEffect(() => {
    // Never let a pending mutation or unfinished draft authorize a period lock.
    onSummaryChangeRef.current?.(busy || hasDraft || staleQueue || refreshPending ? null : summary);
  }, [summary, busy, hasDraft, staleQueue, refreshPending]);

  const loadItems = useCallback(async () => {
    itemAbort.current?.abort();
    const controller = new AbortController();
    itemAbort.current = controller;
    const request = ++itemRequest.current;
    setSelectedIds([]);
    setItems([]);
    setItemsTotal(0);
    setItemsError('');
    if (!selectedInvoice) {
      setStaleQueue(false);
      setLoadingItems(false);
      return;
    }
    setLoadingItems(true);
    try {
      const res = await apiFetch<{ items: ReconciliationItem[]; total: number }>(
        `/api/v1/accounting/reconciliation/invoices/${selectedInvoice.id}/items?${reviewQuery}&page=${page}&pageSize=${pageSize}`,
        { signal: controller.signal }
      );
      if (controller.signal.aborted || request !== itemRequest.current) return;
      setStaleQueue(false);
      setItems(res.items);
      setItemsTotal(res.total);
      setPage(Math.min(page, Math.max(1, Math.ceil(res.total / pageSize))));
    } catch (err) {
      if (controller.signal.aborted || request !== itemRequest.current) return;
      if (err instanceof ApiError && [404, 409].includes(err.status)) setStaleQueue(true);
      setItemsError(err instanceof Error ? err.message : 'Failed to load reconciliation items.');
    } finally {
      if (!controller.signal.aborted && request === itemRequest.current) {
        setLoadingItems(false);
        if (focusAfterReview.current !== null) {
          requestAnimationFrame(() => {
            if (controller.signal.aborted || request !== itemRequest.current) return;
            const id = focusAfterReview.current;
            focusAfterReview.current = null;
            if (document.activeElement !== document.body) return;
            const button = document.getElementById(`review-item-${id}`);
            (button ?? queueRef.current)?.focus();
          });
        }
      }
    }
  }, [selectedInvoice, reviewQuery, page]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      previewAbort.current?.abort();
      summaryAbort.current?.abort();
      itemAbort.current?.abort();
    };
  }, []);

  useEffect(() => {
    setNotice('');
    setErrorMsg('');
    setShowUpload(false);
    resetUploadForm();
    setShowRerun(false);
    setDeleteTarget(null);
    setEditingItemId(null);
    setSelectedIds([]);
    setPage(1);
  }, [periodId]);

  useEffect(() => {
    // A billing mutation can refresh the parent while a reviewer is typing.
    // Keep the reviewed rows and their original revisions until save or cancel.
    if (refreshPending && !reviewing && !writing) void loadSummary();
  }, [refreshPending, reviewing, writing, loadSummary]);

  useEffect(() => {
    void loadItems();
  }, [loadItems]);

  useEffect(() => {
    setBulkNote('');
    setReviewError('');
    setEditingItemId(null);
  }, [selectedInvoiceId, reviewQuery, page]);

  const selectedInvoiceIdForTol = selectedInvoice?.id;
  const selectedInvoiceVersionForTol = selectedInvoice?.review_version;
  const selectedInvoiceTimeTol = selectedInvoice?.time_tolerance_sec;
  const selectedInvoiceDurTol = selectedInvoice?.duration_tolerance_sec;
  const selectedInvoiceAmtTol = selectedInvoice?.amount_tolerance_centavos;
  useEffect(() => {
    if (selectedInvoiceIdForTol !== undefined) {
      setRerunTimeTol(String(selectedInvoiceTimeTol ?? 120));
      setRerunDurTol(String(selectedInvoiceDurTol ?? 10));
      setRerunAmtTol(((selectedInvoiceAmtTol ?? 50) / 100).toFixed(2));
    }
  }, [selectedInvoiceIdForTol, selectedInvoiceVersionForTol, selectedInvoiceTimeTol, selectedInvoiceDurTol, selectedInvoiceAmtTol]);

  function resetUploadForm() {
    previewAbort.current?.abort();
    setPreviewLoading(false);
    setUploadFile(null);
    setCsvPreview(null);
    setProviderName('');
    setManualNumber(null);
    setInvoiceDate('');
    setStartedAtColumn('');
    setDateColumn('');
    setTimeColumn('');
    setCalledNumberColumn('');
    setDurationColumn('');
    setChargeColumn('');
    setCallingNumberColumn('');
    setTrunkColumn('');
    setCallTypeColumn('');
    setExternalRefColumn('');
    setDurationUnit('auto');
    setDateOrder('auto');
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  async function handleFileSelected(e: ChangeEvent<HTMLInputElement>) {
    if (submittingUpload) return;
    const file = e.target.files?.[0];
    previewAbort.current?.abort();
    if (!file) {
      setUploadFile(null);
      setCsvPreview(null);
      setPreviewLoading(false);
      return;
    }
    setErrorMsg('');
    setNotice('');
    const controller = new AbortController();
    previewAbort.current = controller;
    setCsvPreview(null);
    if (file.size > IMPORT_LIMIT) {
      setUploadFile(null);
      setPreviewLoading(false);
      setErrorMsg(uploadLimitMessage(IMPORT_LIMIT));
      e.target.value = '';
      return;
    }
    setUploadFile(file);
    setPreviewLoading(true);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const preview = await apiFetch<CsvPreviewResponse>('/api/v1/accounting/reconciliation/preview-csv', {
        method: 'POST', signal: controller.signal,
        body: formData,
      });
      if (controller.signal.aborted) return;
      setCsvPreview(preview);
      const m = preview.suggestedMapping;
      if (m.startedAtColumn) {
        setTimestampMode('combined');
        setStartedAtColumn(m.startedAtColumn);
        setDateColumn('');
        setTimeColumn('');
      } else if (m.dateColumn) {
        setTimestampMode('split');
        setDateColumn(m.dateColumn);
        setTimeColumn(m.timeColumn || '');
        setStartedAtColumn('');
      } else {
        setTimestampMode('combined');
        setStartedAtColumn('');
        setDateColumn('');
        setTimeColumn('');
      }
      setCalledNumberColumn(m.calledNumberColumn || '');
      setDurationColumn(m.durationColumn || '');
      setChargeColumn(m.chargeColumn || '');
      setCallingNumberColumn(m.callingNumberColumn || '');
      setTrunkColumn(m.trunkColumn || '');
      setCallTypeColumn(m.callTypeColumn || '');
      setExternalRefColumn(m.externalRefColumn || '');
      setDurationUnit(m.durationUnit || 'auto');
      setDateOrder(m.dateOrder || 'auto');
    } catch (err) {
      if (controller.signal.aborted) return;
      setCsvPreview(null);
      setUploadFile(null);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to read CSV headers.');
      if (fileInputRef.current) fileInputRef.current.value = '';
    } finally {
      if (!controller.signal.aborted) setPreviewLoading(false);
    }
  }

  async function handleUploadSubmit(e: FormEvent) {
    e.preventDefault();
    if (freezeQueue || previewLoading || !uploadFile || !csvPreview || fileInputRef.current?.files?.[0] !== uploadFile) return;
    const requestPeriod = periodId;
    setErrorMsg('');
    setNotice('');
    setSubmittingUpload(true);
    try {
      const mapping = {
        ...(timestampMode === 'combined'
          ? { startedAtColumn }
          : { dateColumn, ...(timeColumn ? { timeColumn } : {}) }),
        calledNumberColumn,
        durationColumn,
        chargeColumn,
        ...(callingNumberColumn ? { callingNumberColumn } : {}),
        ...(trunkColumn ? { trunkColumn } : {}),
        ...(callTypeColumn ? { callTypeColumn } : {}),
        ...(externalRefColumn ? { externalRefColumn } : {}),
        durationUnit,
        dateOrder,
      };
      const formData = new FormData();
      formData.append('file', uploadFile);
      formData.append('billingPeriodId', String(requestPeriod));
      formData.append('providerName', providerName.trim());
      formData.append('invoiceNumber', invoiceNumber.trim());
      if (invoiceDate.trim()) formData.append('invoiceDate', invoiceDate.trim());
      formData.append('timeToleranceSec', timeTolSec);
      formData.append('durationToleranceSec', durTolSec);
      formData.append('amountTolerancePhp', amtTolPhp);
      formData.append('mapping', JSON.stringify(mapping));

      const res = await apiFetch<{
        invoice: CarrierInvoice;
        summary: CarrierInvoiceSummary;
        skippedCount: number;
        skippedSamples: string[];
      }>('/api/v1/accounting/reconciliation/invoices', {
        method: 'POST',
        body: formData,
      });

      if (!isCurrentPeriod(requestPeriod)) return;
      setSummary(res.summary);
      setInvoices(prev => [res.invoice, ...prev.filter(item => item.id !== res.invoice.id)]);
      setSelectedInvoiceId(res.invoice.id);
      setSearchTerm('');
      setResolutionFilter('all');
      setMatchFilter(
        res.invoice.variance_count + res.invoice.carrier_only_count + res.invoice.smdr_only_count > 0
          ? 'discrepancies'
          : 'all'
      );
      setPage(1);
      setShowUpload(false);
      resetUploadForm();
      setNotice(
        `Reconciled ${res.invoice.total_lines} line(s) for ${res.invoice.provider_name} (${res.invoice.invoice_number}): ${res.invoice.matched_count} matched, ${res.invoice.variance_count} variance, ${res.invoice.carrier_only_count} carrier-only, ${res.invoice.smdr_only_count} SMDR-only${res.skippedCount > 0 ? ` (${res.skippedCount} unparsed row(s) skipped)` : ''}.` +
        (res.skippedSamples.length ? ' ' + res.skippedSamples.slice(0, 3).map((reason) => reason.slice(0, 160)).join(' · ') : '')
      );
      await loadSummary();
    } catch (err) {
      if (isCurrentPeriod(requestPeriod)) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to reconcile carrier invoice.');
      }
    } finally {
      if (mountedRef.current) setSubmittingUpload(false);
    }
  }

  async function handleInvoiceError(err: unknown, fallback: string, requestPeriod: number) {
    if (!isCurrentPeriod(requestPeriod)) return;
    setErrorMsg(err instanceof Error ? err.message : fallback);
    if (err instanceof ApiError && (err.status === 409 || err.status === 404)) {
      setShowRerun(false);
      await loadSummary();
    }
  }

  async function handleRerunMatching(e: FormEvent) {
    e.preventDefault();
    if (!selectedInvoice || freezeQueue) return;
    const requestPeriod = periodId;
    setErrorMsg('');
    setNotice('');
    setRerunning(true);
    try {
      const res = await apiFetch<{ invoice: CarrierInvoice; summary: CarrierInvoiceSummary }>(
        `/api/v1/accounting/reconciliation/invoices/${selectedInvoice.id}/rerun`,
        {
          method: 'POST',
          body: JSON.stringify({
            expectedVersion: selectedInvoice.review_version,
            timeToleranceSec: Number(rerunTimeTol),
            durationToleranceSec: Number(rerunDurTol),
            amountTolerancePhp: Number(rerunAmtTol),
          }),
        }
      );
      if (!isCurrentPeriod(requestPeriod)) return;
      setSummary(res.summary);
      setShowRerun(false);
      setNotice('Re-ran reconciliation with updated tolerances. Notes were retained for unchanged pairs. Changed exceptions require review again.');
      await loadSummary();
    } catch (err) {
      await handleInvoiceError(err, 'Failed to re-run reconciliation.', requestPeriod);
    } finally {
      if (mountedRef.current) setRerunning(false);
    }
  }

  async function handleDeleteInvoice() {
    if (freezeQueue || !deleteTarget) return;
    const requestPeriod = periodId;
    const invoiceId = deleteTarget.id;
    setErrorMsg('');
    setNotice('');
    setDeletingInvoiceId(invoiceId);
    try {
      const res = await apiFetch<{ deleted: boolean; summary: CarrierInvoiceSummary }>(
        `/api/v1/accounting/reconciliation/invoices/${invoiceId}`,
        { method: 'DELETE', body: JSON.stringify({ expectedVersion: deleteTarget.review_version }) }
      );
      if (!isCurrentPeriod(requestPeriod)) return;
      setDeleteTarget(null);
      setSummary(res.summary);
      setNotice('Carrier invoice batch deleted.');
      await loadSummary();
    } catch (err) {
      if (isCurrentPeriod(requestPeriod)) setDeleteTarget(null);
      await handleInvoiceError(err, 'Failed to delete carrier invoice.', requestPeriod);
    } finally {
      if (mountedRef.current) setDeletingInvoiceId(null);
    }
  }

  function startEditItem(item: ReconciliationItem) {
    setReviewError('');
    setEditingItemId(item.id);
    setEditStatus(item.resolution_status === 'open' ? 'resolved' : item.resolution_status);
    setEditNote(item.resolution_note || '');
  }

  async function handleSaveItemResolution(item: ReconciliationItem) {
    if (busy) return;
    const requestPeriod = periodId;
    setReviewError('');
    setErrorMsg('');
    setSavingItem(true);
    try {
      const res = await apiFetch<{ summary: CarrierInvoiceSummary }>(
        `/api/v1/accounting/reconciliation/items/${item.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            expectedRevision: item.reviewRevision,
            resolutionStatus: editStatus,
            resolutionNote: editNote.trim(),
          }),
        }
      );
      if (!isCurrentPeriod(requestPeriod)) return;
      focusAfterReview.current = item.id;
      setEditingItemId(null);
      setNotice(`Saved review for item #${item.id} as ${editStatus}.`);
      setSummary(res.summary);
      await loadSummary();
    } catch (err) {
      if (isCurrentPeriod(requestPeriod)) {
        setReviewError(err instanceof Error ? err.message : 'Failed to save resolution.');
      }
    } finally {
      if (mountedRef.current) setSavingItem(false);
    }
  }

  async function handleBulkResolve() {
    if (!selectedInvoice || selectedIds.length === 0 || busy) return;
    const requestPeriod = periodId;
    setReviewError('');
    setErrorMsg('');
    setBulkSaving(true);
    try {
      const res = await apiFetch<{ updatedCount: number; summary: CarrierInvoiceSummary }>(
        `/api/v1/accounting/reconciliation/invoices/${selectedInvoice.id}/bulk-resolve`,
        {
          method: 'POST',
          body: JSON.stringify({
            itemIds: selectedIds,
            expectedRevisions: Object.fromEntries(items.filter(item => selectedIds.includes(item.id))
              .map(item => [item.id, item.reviewRevision])),
            resolutionStatus: bulkStatus,
            resolutionNote: bulkNote.trim(),
          }),
        }
      );
      if (!isCurrentPeriod(requestPeriod)) return;
      focusAfterReview.current = 'queue';
      setBulkNote('');
      setSelectedIds([]);
      setSummary(res.summary);
      setNotice(`Updated ${res.updatedCount} reconciliation item(s) to ${bulkStatus}.`);
      await loadSummary();
    } catch (err) {
      if (isCurrentPeriod(requestPeriod)) {
        setReviewError(err instanceof Error ? err.message : 'Bulk update failed.');
      }
    } finally {
      if (mountedRef.current) setBulkSaving(false);
    }
  }

  const exportDisabled = loadingItems || freezeQueue || staleQueue || !itemsTotal || Boolean(reviewError);

  async function handleExportCsv() {
    if (!selectedInvoice || exportDisabled) return;
    const requestPeriod = periodId;
    setExporting(true);
    setErrorMsg('');
    try {
      await apiDownload(
        `/api/v1/accounting/reconciliation/invoices/${selectedInvoice.id}/export.csv?${reviewQuery}`,
        `reconciliation-${periodCode}-${selectedInvoice.invoice_number}-${matchFilter}.csv`
      );
    } catch (err) {
      if (!isCurrentPeriod(requestPeriod)) return;
      if (err instanceof ApiError && [404, 409].includes(err.status)) {
        setStaleQueue(true);
        setItems([]);
        setItemsTotal(0);
        setItemsError(err.message);
        focusQueue();
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to export reconciliation CSV.');
      }
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  }

  const reviewableItems = items.filter(item => !item.evidence_stale);
  const allVisibleSelected = reviewableItems.length > 0 && reviewableItems.every((it) => selectedIds.includes(it.id));
  const coverageWarning = summary && invoiceCoverageWarning(summary);
  const totalPages = Math.max(1, Math.ceil(itemsTotal / pageSize));

  return (
    <section aria-label="Carrier invoice reconciliation" className="carrier-panel glass-panel rounded-[18px] overflow-hidden">
      <div className="px-4 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Carrier invoice reconciliation
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Compare carrier CSV line items against MiCAS SMDR base cost (before markup and tax) for {periodLabel}.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {canMutate && (
            <button
              type="button"
              disabled={freezeQueue}
              aria-expanded={showUpload}
              onClick={() => {
                setShowUpload((prev) => !prev);
                setShowRerun(false);
              }}
              className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-semibold whitespace-nowrap"
            >
              <Upload className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Upload Carrier CSV</span>
            </button>
          )}
          {periodLocked && (
            <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400 font-medium">
              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Read-only (locked)</span>
            </span>
          )}
        </div>
      </div>

      {(notice || errorMsg) && (
        <div className="px-4 pt-3 space-y-2">
          {notice && (
            <div className="glass-notice px-3.5 py-2 text-xs rounded-[12px] text-slate-900 dark:text-slate-100 flex items-center justify-between gap-2">
              <span role="status" className="min-w-0 [overflow-wrap:anywhere]">{notice}</span>
              <button type="button" aria-label="Dismiss notice" onClick={() => setNotice('')} className="text-slate-500 hover:text-slate-700 dark:hover:text-slate-200">
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
          {errorMsg && (
            <div className="px-3.5 py-2 text-xs rounded-[12px] border border-red-400/40 bg-red-500/15 text-red-900 dark:text-red-200 flex items-center justify-between gap-2">
              <span role="alert" className="min-w-0 [overflow-wrap:anywhere]">{errorMsg}</span>
              <button type="button" aria-label="Dismiss error" onClick={() => setErrorMsg('')} className="text-red-700 dark:text-red-300">
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      )}

      {/* Upload & Column Mapping Form */}
      {canMutate && (
        <form hidden={!showUpload} onSubmit={handleUploadSubmit} className="m-4 glass-subsurface border border-[var(--glass-line)] rounded-[14px] p-4 space-y-4 text-xs">
          <fieldset disabled={freezeQueue} className="min-w-0 space-y-4 disabled:opacity-75">
          <div className="flex items-start justify-between gap-3">
            <div>
              <div className="font-semibold text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                <FileSpreadsheet className="w-4 h-4 text-[var(--dashboard-accent)]" aria-hidden="true" />
                <span>Import carrier invoice CSV</span>
              </div>
              <p className="text-slate-600 dark:text-slate-400 mt-0.5">
                Upload a CSV export from your carrier, verify the mapped columns, and run tolerance-based matching against SMDR base costs.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                setShowUpload(false);
                resetUploadForm();
              }}
              className="text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 disabled:opacity-50"
              aria-label="Close upload form"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <label className="flex flex-col gap-1 md:col-span-2">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">CSV file (max 5 MiB)</span>
              <input
                required
                ref={fileInputRef}
                type="file"
                accept=".csv,text/csv"
                onChange={handleFileSelected}
                className="glass-input px-2.5 py-1.5 rounded-[11px] text-xs file:mr-2 file:py-0.5 file:px-2 file:rounded-[6px] file:border-0 file:bg-slate-200 dark:file:bg-slate-700 file:text-xs file:font-medium"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Carrier / provider</span>
              <input
                type="text"
                required
                placeholder="e.g. Primary SIP Provider"
                maxLength={120}
                value={providerName}
                onChange={(e) => setProviderName(e.target.value)}
                className="glass-input px-2.5 py-1.5 rounded-[11px]"
              />
            </label>
            <label className="flex flex-col gap-1">
              <span className="text-[11px] text-slate-600 dark:text-slate-400">Invoice number</span>
              <input
                type="text"
                required
                placeholder="e.g. INV-2026-1201"
                maxLength={80}
                value={invoiceNumber}
                onChange={(e) => setManualNumber(e.target.value)}
                className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono"
              />
            </label>
          </div>

          {previewLoading && (
            <div role="status" className="text-slate-600 dark:text-slate-400 py-2">Analyzing CSV headers and preview rows...</div>
          )}

          {csvPreview && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--glass-line)] pt-3">
                <div className="font-medium [overflow-wrap:anywhere] text-slate-800 dark:text-slate-200">
                  Detected {csvPreview.headers.length} columns · {csvPreview.totalRows.toLocaleString()} call row(s) in {csvPreview.filename}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Timestamp format:</span>
                  <div className="glass-seg" role="group" aria-label="Timestamp format">
                    <button
                      type="button"
                      aria-pressed={timestampMode === 'combined'}
                      onClick={() => setTimestampMode('combined')}
                      className="glass-seg-btn"
                    >
                      Combined
                    </button>
                    <button
                      type="button"
                      aria-pressed={timestampMode === 'split'}
                      onClick={() => setTimestampMode('split')}
                      className="glass-seg-btn"
                    >
                      Date + Time
                    </button>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {timestampMode === 'combined' ? (
                  <label className="flex flex-col gap-1">
                    <span className="text-[11px] text-slate-600 dark:text-slate-400">Date / Time column *</span>
                    <select
                      required
                      value={startedAtColumn}
                      onChange={(e) => setStartedAtColumn(e.target.value)}
                      className="glass-input px-2.5 py-1.5 rounded-[11px]"
                    >
                      <option value="">Select column…</option>
                      {csvPreview.headers.map((h) => (
                        <option key={h} value={h}>{h}</option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <>
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-slate-600 dark:text-slate-400">Date column *</span>
                      <select
                        required
                        value={dateColumn}
                        onChange={(e) => setDateColumn(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      >
                        <option value="">Select column…</option>
                        {csvPreview.headers.map((h) => (
                          <option key={h} value={h}>{h}</option>
                        ))}
                      </select>
                    </label>
                    <label className="flex flex-col gap-1">
                      <span className="text-[11px] text-slate-600 dark:text-slate-400">Time column</span>
                      <select
                        value={timeColumn}
                        onChange={(e) => setTimeColumn(e.target.value)}
                        className="glass-input px-2.5 py-1.5 rounded-[11px]"
                      >
                        <option value="">None</option>
                        {csvPreview.headers.map((h) => (
                          <option key={h} value={h}>{h}</option>
                        ))}
                      </select>
                    </label>
                  </>
                )}

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Called / Destination # *</span>
                  <select
                    required
                    value={calledNumberColumn}
                    onChange={(e) => setCalledNumberColumn(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="">Select column…</option>
                    {csvPreview.headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Duration column *</span>
                  <select
                    required
                    value={durationColumn}
                    onChange={(e) => setDurationColumn(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="">Select column…</option>
                    {csvPreview.headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Charge / Amount column (PHP) *</span>
                  <select
                    required
                    value={chargeColumn}
                    onChange={(e) => setChargeColumn(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="">Select column…</option>
                    {csvPreview.headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Calling / Ext (optional)</span>
                  <select
                    value={callingNumberColumn}
                    onChange={(e) => setCallingNumberColumn(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="">None</option>
                    {csvPreview.headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Trunk (optional)</span>
                  <select
                    value={trunkColumn}
                    onChange={(e) => setTrunkColumn(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="">None</option>
                    {csvPreview.headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">External Ref (optional)</span>
                  <select
                    value={externalRefColumn}
                    onChange={(e) => setExternalRefColumn(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="">None</option>
                    {csvPreview.headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Duration unit</span>
                  <select
                    value={durationUnit}
                    onChange={(e) => setDurationUnit(e.target.value as 'auto' | 'seconds' | 'minutes')}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="auto">Auto-detect</option>
                    <option value="seconds">Seconds</option>
                    <option value="minutes">Minutes</option>
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3 border-t border-[var(--glass-line)] pt-3">
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Invoice date (optional)</span>
                  <input
                    type="date"
                    value={invoiceDate}
                    onChange={(e) => setInvoiceDate(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Date order</span>
                  <select
                    value={dateOrder}
                    onChange={(e) => setDateOrder(e.target.value as 'auto' | 'mdy' | 'dmy')}
                    className="glass-input px-2.5 py-1.5 rounded-[11px]"
                  >
                    <option value="auto">Auto (YYYY-MM-DD / MDY)</option>
                    <option value="mdy">MM/DD/YYYY</option>
                    <option value="dmy">DD/MM/YYYY</option>
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Time window (±sec)</span>
                  <input
                    type="number"
                    min={0}
                    max={3600}
                    required
                    value={timeTolSec}
                    onChange={(e) => setTimeTolSec(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Duration tolerance (±sec)</span>
                  <input
                    type="number"
                    min={0}
                    max={600}
                    required
                    value={durTolSec}
                    onChange={(e) => setDurTolSec(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[11px] text-slate-600 dark:text-slate-400">Charge tolerance (±PHP)</span>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    max={10000}
                    required
                    value={amtTolPhp}
                    onChange={(e) => setAmtTolPhp(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                  />
                </label>
              </div>

              {/* Sample CSV preview table */}
              <div tabIndex={0} role="region" aria-label="CSV sample preview table" className="border border-[var(--glass-line)] rounded-[10px] overflow-x-auto bg-white/40 dark:bg-slate-900/40">
                <table className="w-full text-[11px]">
                  <thead className="border-b border-[var(--glass-line)] text-slate-600 dark:text-slate-400">
                    <tr>
                      {csvPreview.headers.map((h) => (
                        <th key={h} className="text-left px-2.5 py-1.5 font-medium whitespace-nowrap">
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--glass-line)]">
                    {csvPreview.sampleRows.map((row, idx) => (
                      <tr key={idx}>
                        {csvPreview.headers.map((h, colIdx) => (
                          <td key={`${idx}-${h}`} className="px-2.5 py-1 font-mono whitespace-nowrap text-slate-700 dark:text-slate-300">
                            {row[colIdx] || '—'}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setShowUpload(false);
                    resetUploadForm();
                  }}
                  className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingUpload}
                  className="glass-btn-primary px-4 py-1.5 rounded-[11px] font-semibold disabled:opacity-60"
                >
                  {submittingUpload ? 'Reconciling…' : 'Run Reconciliation'}
                </button>
              </div>
            </div>
          )}
          </fieldset>
        </form>
      )}

      {/* Body */}
      {summaryError ? (
        <div className="p-4 text-xs flex flex-wrap gap-2 items-center">
          <span role="alert">{summaryError}</span>
          <button type="button" className="glass-btn-secondary px-3 py-1.5 rounded-[10px] font-medium" onClick={loadSummary}>Retry summary</button>
        </div>
      ) : loadingSummary && invoices.length === 0 ? (
        <div className="px-4 py-8 text-center text-xs text-slate-500 dark:text-slate-400">
          Loading carrier reconciliation data…
        </div>
      ) : invoices.length === 0 ? (
        <div className="px-4 py-8 text-center space-y-2 text-xs">
          <div className="text-slate-700 dark:text-slate-300 font-medium">
            No carrier invoices uploaded for {periodLabel} yet.
          </div>
          <p className="text-slate-500 dark:text-slate-400 max-w-md mx-auto">
            {periodLocked
              ? 'This billing period was closed without an attached carrier invoice reconciliation batch.'
              : 'Upload a carrier billing CSV to match line items against MiCAS SMDR base costs before closing the month.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4 p-4">
          {summary && summary.invoiceCount > 1 && (
            <div className="glass-subsurface rounded-xl p-3 text-xs space-y-1">
              <div className="flex flex-wrap gap-x-4 gap-y-1 tabular-nums">
                <strong>{periodLabel} · {summary.invoiceCount} invoices</strong>
                <span>Carrier {formatPhp(summary.carrierTotalCentavos)}</span>
                <span>SMDR {formatPhp(summary.smdrTotalCentavos)}</span>
                <span>Variance {formatSignedCentavos(summary.varianceTotalCentavos)}</span>
              </div>
              <p className="app-muted">The period uses the latest reconciliation for each call. Each invoice below has its own review queue.</p>
            </div>
          )}
          {/* Invoice selector + summary strip */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-2 min-w-0 max-w-full">
              <span className="text-slate-600 dark:text-slate-400">Invoice batch</span>
              <select
                disabled={freezeQueue}
                aria-label="Invoice batch"
                className="glass-input min-w-0 max-w-full px-3 py-1.5 rounded-[11px] font-medium"
                value={selectedInvoice ? String(selectedInvoice.id) : ''}
                onChange={(e) => {
                  setSelectedInvoiceId(Number(e.target.value));
                  setNotice('');
                  setErrorMsg('');
                  setShowRerun(false);
                  setPage(1);
                  setEditingItemId(null);
                  setDeleteTarget(null);
                }}
              >
                {invoices.map((inv) => (
                  <option key={inv.id} value={String(inv.id)}>
                    {inv.provider_name} · {inv.invoice_number} ({inv.total_lines} lines)
                  </option>
                ))}
              </select>
              {selectedInvoice && (
                <span className="text-slate-500 dark:text-slate-400">
                  ±{selectedInvoice.time_tolerance_sec}s time · ±{selectedInvoice.duration_tolerance_sec}s dur · ±{formatPhp(selectedInvoice.amount_tolerance_centavos)}
                </span>
              )}
            </div>

            {selectedInvoice && canMutate && (
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={freezeQueue}
                  onClick={() => setShowRerun((s) => !s)}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[10px] font-medium"
                >
                  <SlidersHorizontal aria-hidden="true" className="w-3.5 h-3.5" />
                  <span>Adjust Tolerances</span>
                </button>
                <button
                  type="button"
                  disabled={freezeQueue}
                  onClick={() => setDeleteTarget(selectedInvoice)}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[10px] text-red-700 dark:text-red-300 font-medium"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Delete</span>
                </button>
                <Modal open={Boolean(deleteTarget)} size="sm" ariaLabelledBy="remove-invoice"
                  onClose={() => { if (!writing) setDeleteTarget(null); }} panelClassName="p-5 space-y-3">
                  <h3 id="remove-invoice" className="text-base font-semibold">Delete invoice batch?</h3>
                  <p className="text-sm [overflow-wrap:anywhere]">
                    This will permanently remove {deleteTarget?.provider_name} invoice {deleteTarget?.invoice_number} from {periodLabel},
                    including its matching results, review notes and disputes.
                  </p>
                  <div className="flex flex-wrap justify-end gap-2">
                    <button type="button" disabled={writing} onClick={() => setDeleteTarget(null)}
                      className="glass-btn-secondary px-3 py-2 rounded-[10px]">Cancel</button>
                    <button type="button" disabled={freezeQueue} onClick={handleDeleteInvoice}
                      className="px-3 py-2 rounded-[10px] bg-red-700 text-white font-semibold disabled:opacity-60">
                      {deletingInvoiceId !== null ? 'Deleting…' : 'Delete batch'}
                    </button>
                  </div>
                </Modal>
              </div>
            )}
          </div>

          {showRerun && selectedInvoice && canMutate && (
            <form
              onSubmit={handleRerunMatching}
              className="glass-subsurface border border-[var(--glass-line)] rounded-[12px] p-3 flex flex-wrap items-end gap-3 text-xs"
            >
              <label className="flex flex-col gap-1 w-36">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">Time window (±sec)</span>
                <input
                  type="number"
                  min={0}
                  max={3600}
                  required
                  disabled={freezeQueue}
                  value={rerunTimeTol}
                  onChange={(e) => setRerunTimeTol(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[10px] font-mono tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-1 w-40">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">Duration tolerance (±sec)</span>
                <input
                  type="number"
                  min={0}
                  max={600}
                  required
                  disabled={freezeQueue}
                  value={rerunDurTol}
                  onChange={(e) => setRerunDurTol(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[10px] font-mono tabular-nums"
                />
              </label>
              <label className="flex flex-col gap-1 w-40">
                <span className="text-[11px] text-slate-600 dark:text-slate-400">Charge tolerance (±PHP)</span>
                <input
                  type="number"
                  step="0.01"
                  min={0}
                  max={10000}
                  required
                  disabled={freezeQueue}
                  value={rerunAmtTol}
                  onChange={(e) => setRerunAmtTol(e.target.value)}
                  className="glass-input px-2.5 py-1.5 rounded-[10px] font-mono tabular-nums"
                />
              </label>
              <button
                type="submit"
                disabled={freezeQueue}
                className="glass-btn-primary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] font-semibold disabled:opacity-60"
              >
                <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{rerunning ? 'Re-running…' : 'Re-run Matching'}</span>
              </button>
              <button
                type="button"
                disabled={freezeQueue}
                onClick={() => setShowRerun(false)}
                className="glass-btn-secondary px-3 py-1.5 rounded-[10px] disabled:opacity-60"
              >
                Cancel
              </button>
            </form>
          )}

          {selectedInvoice && (
            <>
              {/* Metric strip */}
              <div className="carrier-totals grid gap-3 text-xs">
                <div className="glass-subsurface border border-[var(--glass-line)] rounded-[12px] p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Carrier billed</div>
                  <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {formatPhp(selectedInvoice.carrier_total_centavos)}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {selectedInvoice.total_lines.toLocaleString()} invoice line(s)
                    {selectedInvoice.skipped_lines === null ? ' · Skipped count unavailable'
                      : selectedInvoice.skipped_lines > 0 ? ` · ${selectedInvoice.skipped_lines.toLocaleString()} skipped` : ''}
                  </div>
                </div>
                <div className="glass-subsurface border border-[var(--glass-line)] rounded-[12px] p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">SMDR base cost</div>
                  <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {formatPhp(selectedInvoice.smdr_total_centavos)}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    Before markup & tax
                  </div>
                </div>
                <div className="glass-subsurface border border-[var(--glass-line)] rounded-[12px] p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Net variance (carrier − SMDR)</div>
                  <div
                    className={`text-base font-semibold font-mono tabular-nums mt-0.5 ${
                      selectedInvoice.variance_total_centavos > 0
                        ? 'text-red-700 dark:text-red-300'
                        : selectedInvoice.variance_total_centavos < 0
                          ? 'text-sky-700 dark:text-sky-300'
                          : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {formatSignedCentavos(selectedInvoice.variance_total_centavos)}
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {selectedInvoice.matched_count} matched · {selectedInvoice.variance_count} variance
                  </div>
                </div>
                <div className="glass-subsurface border border-[var(--glass-line)] rounded-[12px] p-3">
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">Review queue status</div>
                  <div className="text-base font-semibold font-mono tabular-nums text-slate-900 dark:text-slate-100 mt-0.5">
                    {(selectedInvoice.open_discrepancy_count ?? 0).toLocaleString()} open
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                    {selectedInvoice.carrier_only_count} carrier-only · {selectedInvoice.smdr_only_count} SMDR-only · {selectedInvoice.disputed_count ?? 0} disputed
                  </div>
                </div>
              </div>

              {coverageWarning && (
                <p className="glass-notice px-3.5 py-2 text-xs rounded-[12px]">
                  {coverageWarning} Check the original invoices against the imported rows.
                </p>
              )}

              {summary && (summary.openDiscrepancyCount > 0 || summary.disputedCount > 0) && !periodLocked && (
                <div className="px-3.5 py-2 text-xs rounded-[12px] border border-amber-400/40 bg-amber-500/12 text-amber-900 dark:text-amber-200 flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>
                    {summary.openDiscrepancyCount} open and {summary.disputedCount} disputed reconciliation item(s) across {periodLabel}. Locking the period remains allowed with a warning.
                  </span>
                </div>
              )}

              {/* Filters & search */}
              <div className="flex flex-wrap items-center justify-between gap-2.5 text-xs">
                <div className="glass-seg carrier-tabs" role="group" aria-label="Match status filter">
                  {MATCH_FILTER_LABELS.map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={freezeQueue}
                      aria-pressed={matchFilter === opt.key}
                      onClick={() => {
                        setMatchFilter(opt.key);
                        setPage(1);
                      }}
                      className="glass-seg-btn"
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    disabled={freezeQueue}
                    aria-label="Resolution status filter"
                    value={resolutionFilter}
                    onChange={(e) => {
                      setResolutionFilter(e.target.value);
                      setPage(1);
                    }}
                    className="glass-input px-2.5 py-1.5 rounded-[10px]"
                  >
                    <option value="all">All resolutions</option>
                    <option value="open">Open</option>
                    <option value="accepted">Accepted</option>
                    <option value="disputed">Disputed</option>
                    <option value="resolved">Resolved</option>
                  </select>

                  <label className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" aria-hidden="true" />
                    <input
                      type="text"
                      disabled={freezeQueue}
                      aria-label="Search reconciliation items"
                      maxLength={100}
                      value={searchTerm}
                      onChange={(e) => {
                        setSearchTerm(e.target.value);
                        setPage(1);
                      }}
                      placeholder="Search number, employee, ref…"
                      className="glass-input pl-8 pr-2.5 py-1.5 rounded-[10px] w-52"
                    />
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2">
                  <span role="status" className="tabular-nums">
                    {loadingItems ? 'Loading…' : itemsError ? 'Queue unavailable' :
                      `${itemsTotal.toLocaleString()} ${itemsTotal === 1 ? 'result' : 'results'}`}
                    {!loadingItems && totalPages > 1 && <span className="sr-only"> · Page {page} of {totalPages}</span>}
                  </span>
                  {(matchFilter !== 'all' || resolutionFilter !== 'all' || searchTerm) &&
                    <button type="button" disabled={freezeQueue} className="underline underline-offset-2" onClick={() => {
                      setMatchFilter('all');
                      setResolutionFilter('all');
                      setSearchTerm('');
                      setPage(1);
                    }}>Clear filters</button>}
                </div>
                {reviewing && <span className="app-muted">Save or clear the current review before exporting.</span>}
                <button type="button" onClick={handleExportCsv} disabled={exportDisabled}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] font-medium disabled:opacity-50">
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  {exporting ? 'Exporting…' : 'Export results as CSV'}
                </button>
              </div>

              {reviewing && refreshPending && (
                <p role="status" className="text-xs app-muted">
                  Billing data changed. The queue will refresh after you save or cancel this review.
                </p>
              )}
              {/* Bulk action bar */}
              {reviewError && <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-red-700 dark:text-red-300">
                {reviewError}
                <button type="button" className="glass-btn-secondary px-3 py-2" disabled={busy} onClick={() => {
                  setReviewError('');
                  setEditingItemId(null);
                  setSelectedIds([]);
                  setBulkNote('');
                  void loadSummary();
                }}>Discard edits and refresh queue</button>
              </div>}
              {canMutate && selectedIds.length > 0 && (
                <div className="glass-subsurface border border-[var(--glass-line)] rounded-[12px] px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="font-medium text-slate-800 dark:text-slate-200">
                    {selectedIds.length} item(s) selected
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Bulk resolution status"
                      disabled={busy}
                      value={bulkStatus}
                      onChange={(e) => setBulkStatus(e.target.value as ReconciliationItem['resolution_status'])}
                      className="glass-input px-2 py-1 rounded-[9px]"
                    >
                      <option value="accepted">Accepted</option>
                      <option value="resolved">Resolved</option>
                      <option value="disputed">Disputed</option>
                      <option value="open">Re-open</option>
                    </select>
                    <input
                      type="text"
                      maxLength={500}
                      disabled={busy}
                      aria-label="Bulk resolution note"
                      value={bulkNote}
                      onChange={(e) => setBulkNote(e.target.value)}
                      placeholder="Optional note for selected rows"
                      className="glass-input px-2.5 py-1 rounded-[9px] w-52"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleBulkResolve}
                      className="glass-btn-primary px-3 py-1 rounded-[9px] font-semibold disabled:opacity-60"
                    >
                      {bulkSaving ? 'Saving…' : 'Apply'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      className="glass-btn-secondary px-3 py-1 rounded-[9px] disabled:opacity-60"
                      onClick={() => setSelectedIds([])}
                    >
                      Clear selection
                    </button>
                  </div>
                </div>
              )}

              {/* Review Queue Table */}
              <div ref={queueRef} tabIndex={0} role="region" aria-label="Invoice review queue table" className="scroll-mt-24 border border-[var(--glass-line)] rounded-[14px] overflow-x-auto">
                <table aria-label="Invoice review queue" className="carrier-queue w-full text-xs">
                  <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b border-[var(--glass-line)]">
                    <tr>
                      {canMutate && (
                        <th className="px-3 py-2.5 w-8">
                          <label className="inline-flex gap-2 items-center">
                            <input
                              disabled={!reviewableItems.length || busy || editingItemId !== null}
                              type="checkbox"
                              checked={allVisibleSelected}
                              onChange={(e) =>
                                setSelectedIds(e.target.checked ? reviewableItems.map((it) => it.id) : [])
                              }
                              aria-label={reviewableItems.length === items.length ? 'Select all visible rows' : 'Select all current rows'}
                            />
                            <span className="hidden">Select this page</span>
                          </label>
                        </th>
                      )}
                      <th className="text-left px-3 py-2.5 font-medium whitespace-nowrap">Match</th>
                      <th className="text-left px-3 py-2.5 font-medium">Carrier line</th>
                      <th className="text-left px-3 py-2.5 font-medium">SMDR call</th>
                      <th className="text-right px-3 py-2.5 font-medium whitespace-nowrap">Carrier</th>
                      <th className="text-right px-3 py-2.5 font-medium whitespace-nowrap">SMDR cost</th>
                      <th className="text-right px-3 py-2.5 font-medium whitespace-nowrap">Variance</th>
                      <th className="text-left px-3 py-2.5 font-medium">Reason & resolution</th>
                      {canMutate && <th className="text-right px-3 py-2.5 font-medium">Action</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--glass-line)]">
                    {loadingItems ? (
                      <tr>
                        <td colSpan={canMutate ? 9 : 7} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                          Loading reconciliation items…
                        </td>
                      </tr>
                    ) : itemsError ? (
                      <tr>
                        <td colSpan={canMutate ? 9 : 7} className="px-4 py-6 text-center">
                          <span role="alert">{itemsError}</span>
                          <button type="button" disabled={busy} onClick={() => {
                            focusQueue();
                            if (staleQueue) void loadSummary();
                            else void loadItems();
                          }} className="glass-btn-secondary px-3 py-1.5 rounded-[10px] font-medium ml-2">
                            {staleQueue ? 'Refresh queue' : 'Retry queue'}
                          </button>
                        </td>
                      </tr>
                    ) : items.length === 0 ? (
                      <tr>
                        <td colSpan={canMutate ? 9 : 7} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                          No reconciliation items match the current filters.
                        </td>
                      </tr>
                    ) : (
                      items.map((item) => {
                        const isEditing = canMutate && editingItemId === item.id;
                        const checked = selectedIds.includes(item.id);
                        return (
                          <tr key={item.id} className="review-row align-top hover:bg-[var(--glass-hover)]">
                            {canMutate && (
                              <td className="review-select px-3 py-2.5">
                                <input
                                  type="checkbox"
                                  disabled={!!item.evidence_stale || busy || editingItemId !== null}
                                  checked={checked}
                                  onChange={(e) =>
                                    setSelectedIds((prev) =>
                                      e.target.checked
                                        ? [...prev, item.id]
                                        : prev.filter((id) => id !== item.id)
                                    )
                                  }
                                  aria-label={`Select reconciliation item ${item.id}`}
                                />
                              </td>
                            )}
                            <td className="review-match px-3 py-2.5 whitespace-nowrap">
                              <div className={`font-semibold ${MATCH_STATUS_CLASS[item.match_status]}`}>
                                {MATCH_STATUS_LABEL[item.match_status]}
                              </div>
                              <div className={`text-[11px] capitalize ${RESOLUTION_STATUS_CLASS[item.resolution_status]}`}>
                                {item.resolution_status}
                              </div>
                            </td>
                            <td data-label="Carrier line" className="px-3 py-2.5">
                              {item.invoice_line_id ? (
                                <>
                                  <div className="font-mono text-slate-900 dark:text-slate-100">
                                    {item.carrier_called_number}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                                    {formatTimestamp(item.carrier_started_at)} · {formatDuration(item.carrier_duration_sec ?? 0)}
                                  </div>
                                  {item.carrier_ref && (
                                    <div className="text-[11px] text-slate-500 dark:text-slate-400">
                                      Ref: {item.carrier_ref}
                                    </div>
                                  )}
                                </>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td data-label="SMDR call" className="px-3 py-2.5">
                              {item.logical_call_id ? (
                                <>
                                  <div className="font-mono text-slate-900 dark:text-slate-100">
                                    {item.smdr_called_number}
                                  </div>
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                                    {formatTimestamp(item.smdr_started_at)} · {formatDuration(item.smdr_duration_sec ?? 0)}
                                  </div>
                                  <div className="text-[11px] text-slate-600 dark:text-slate-300">
                                    {formatEmployeeLabel(item.smdr_employee_name, item.smdr_extension)}
                                    {item.smdr_department_name ? ` · ${item.smdr_department_name}` : ''}
                                  </div>
                                </>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td data-label="Carrier" className="review-amount px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-slate-900 dark:text-slate-100">
                              {item.invoice_line_id ? formatPhp(item.carrier_charge_centavos) : '—'}
                            </td>
                            <td data-label="SMDR cost" className="review-amount px-3 py-2.5 text-right font-mono tabular-nums whitespace-nowrap text-slate-900 dark:text-slate-100">
                              {item.logical_call_id ? formatPhp(item.smdr_base_cost_centavos) : '—'}
                            </td>
                            <td data-label="Variance"
                              className={`review-amount px-3 py-2.5 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                                item.amount_delta_centavos > 0
                                  ? 'text-red-700 dark:text-red-300'
                                  : item.amount_delta_centavos < 0
                                    ? 'text-sky-700 dark:text-sky-300'
                                    : 'text-emerald-700 dark:text-emerald-400'
                              }`}
                            >
                              {formatSignedCentavos(item.amount_delta_centavos)}
                            </td>
                            <td className="px-3 py-2.5 max-w-xs">
                              <div className="text-slate-800 dark:text-slate-200">{item.match_reason}</div>
                              {!periodLocked && !!item.evidence_stale && (
                                <p className="font-medium text-amber-800 dark:text-amber-300">
                                  Call data changed or cannot be verified. Re-run matching before reviewing.
                                </p>
                              )}
                              {isEditing ? (
                                <div className="mt-2 space-y-2">
                                  <select
                                    autoFocus
                                    aria-label="Item resolution status"
                                    disabled={savingItem}
                                    value={editStatus}
                                    onChange={(e) => setEditStatus(e.target.value as ReconciliationItem['resolution_status'])}
                                    className="glass-input w-full px-2 py-1 rounded-[8px] text-xs"
                                  >
                                    <option value="open">Open</option>
                                    <option value="accepted">Accepted</option>
                                    <option value="disputed">Disputed</option>
                                    <option value="resolved">Resolved</option>
                                  </select>
                                  <input
                                    type="text"
                                    maxLength={500}
                                    disabled={savingItem}
                                    aria-label="Item resolution note"
                                    value={editNote}
                                    onChange={(e) => setEditNote(e.target.value)}
                                    placeholder="Add resolution or dispute note…"
                                    className="glass-input w-full px-2 py-1 rounded-[8px] text-xs"
                                  />
                                  <div className="flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      disabled={savingItem}
                                      onClick={() => handleSaveItemResolution(item)}
                                      className="glass-btn-primary inline-flex items-center gap-1 px-2.5 py-1 rounded-[8px] text-[11px] font-semibold"
                                    >
                                      <Check className="w-3 h-3" aria-hidden="true" />
                                      <span>{savingItem ? 'Saving…' : 'Save'}</span>
                                    </button>
                                    <button
                                      type="button"
                                      disabled={savingItem}
                                      onClick={() => {
                                        setEditingItemId(null);
                                        setReviewError('');
                                        requestAnimationFrame(() => document.getElementById(`review-item-${item.id}`)?.focus());
                                      }}
                                      className="glass-btn-secondary px-2.5 py-1 rounded-[8px] text-[11px] disabled:opacity-60"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                </div>
                              ) : item.resolution_note ? (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                  {item.resolution_note}
                                  {item.resolved_by ? ` — ${item.resolved_by}` : ''}
                                </div>
                              ) : item.resolved_by ? (
                                <div className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                                  Updated by {item.resolved_by}
                                </div>
                              ) : null}
                            </td>
                            {canMutate && (
                              <td className="review-action px-3 py-2.5 text-right whitespace-nowrap">
                                {!isEditing && (
                                  <button
                                    type="button"
                                    disabled={!!item.evidence_stale || freezeQueue}
                                    id={`review-item-${item.id}`}
                                    onClick={() => startEditItem(item)}
                                    className="glass-btn-secondary px-2.5 py-1 rounded-[8px] text-[11px] font-medium disabled:opacity-50"
                                  >
                                    Review
                                  </button>
                                )}
                              </td>
                            )}
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              {/* Pagination */}
              {itemsTotal > pageSize && (
                <div className="flex flex-wrap gap-2 items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                  <div>
                    Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, itemsTotal)} of {itemsTotal.toLocaleString()} item(s)
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={freezeQueue || loadingItems || page <= 1}
                      onClick={() => goToPage(page - 1)}
                      className="glass-btn-secondary px-2.5 py-1 rounded-[9px] disabled:opacity-50"
                    >
                      Previous
                    </button>
                    <span className="font-mono tabular-nums">
                      Page {page} / {totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={freezeQueue || loadingItems || page >= totalPages}
                      onClick={() => goToPage(page + 1)}
                      className="glass-btn-secondary px-2.5 py-1 rounded-[9px] disabled:opacity-50"
                    >
                      Next
                    </button>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
