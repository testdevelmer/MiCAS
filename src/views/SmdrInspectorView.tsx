import { WorkspaceFeedback } from '../components/ui/WorkspaceFeedback.tsx';
import { useClipboardFeedback } from '../lib/useClipboardFeedback.ts';
import { IMPORT_LIMIT, uploadLimitMessage } from '../lib/upload-limits.ts';
import { Check, Copy, RefreshCw, Trash2, Upload } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Modal } from '../components/ui/Modal.tsx';
import { useConfirmUnsavedChanges, useUnsavedChanges } from '../lib/unsavedChanges.tsx';
import { SmdrLiveVerification } from '../components/SmdrLiveVerification.tsx';
import { getTabId, getTabPanelId, Tabs } from '../components/ui/Tabs.tsx';
import { ApiError, apiFetch } from '../lib/api.ts';
import { formatServerTime, localYear } from '../lib/date.ts';
import type { UserRole } from '../types/smdr.ts';

const recoveryIssues = {
  INVALID_CAPTURE_METADATA: 'Missing or invalid capture ID, timestamp or source. Automatic recovery skipped this capture.',
  UNVERIFIED_DATABASE: 'Database origin unverified. Automatic recovery skipped this capture.',
  ALREADY_COMMITTED_UNACKED: 'Already stored. Waiting for disk acknowledgment.',
  MISSING_IMPORT_METADATA: 'Missing historical import details.',
  INCOMPLETE_BATCH: 'Incomplete historical import.',
  PENDING_RECOVERY: 'Awaiting recovery.',
};

interface QuarantinePage {
  page: number;
  pages: number;
  total: number;
  unresolved: number;
}

interface QuarantineError {
  revision: string;
  id: number;
  raw_record_id: number;
  pbx_id: number;
  pbx_name: string;
  configured_profile: string;
  detected_profile: string | null;
  error_code: string;
  error_message: string;
  raw_text: string;
  record_length: number;
  resolved: number;
  resolution_status?: string | null;
  superseded_by_raw_record_id?: number | null;
  superseded_by_logical_call_id?: number | null;
  resolution_note?: string | null;
  created_at: string;
  source_type?: string;
  import_year?: number | null;
  import_start_date?: string | null;
  import_end_date?: string | null;
}

interface RawRecord {
  error_code: string | null;
  error_message: string | null;
  id: number;
  pbx_name: string;
  received_at: string;
  source_type: string;
  raw_text: string;
  record_length: number;
  detected_profile: string | null;
  parse_status: string;
}

interface ProfileSpec {
  code: string;
  name: string;
  recordLength: number;
  description: string;
  configRequirements: string;
  fields: Array<{ name: string; label: string; start: number; end: number; type: string }>;
}

interface ControllerOption {
  configRevision: string;
  parser_profile: string;
  id: number;
  name: string;
  home_area_code: string;
  site_name: string;
}

// Bound rendering for malformed captures. Copy Raw Line still uses the original value.
const RAW_PREVIEW_LIMIT = 512;

function buildByteRuler(length: number) {
  let hundreds = '';
  let tens = '';
  let ones = '';
  const total = Math.max(length, 60);
  for (let i = 1; i <= total; i++) {
    hundreds += i >= 100 && i % 10 === 0 ? String(Math.floor(i / 100) % 10) : ' ';
    tens += i % 10 === 0 ? String(Math.floor(i / 10) % 10) : ' ';
    ones += String(i % 10);
  }
  return { hundreds: total >= 100 ? hundreds : '', tens, ones };
}

export function SmdrInspectorView({
  userRole,
  onAlertsChanged,
  routeTab, onRouteTabChange, siteFilter, onShowAllSites,
}: {
  userRole?: UserRole;
  onAlertsChanged?: () => void;
  routeTab?: string;
  onRouteTabChange: (tab: string) => void;
  siteFilter: string;
  onShowAllSites: () => void;
}) {
  const canManageSmdr = !userRole || userRole === 'Super Administrator' || userRole === 'System Administrator';
  type InspectorTabId = 'raw' | 'quarantine' | 'stream' | 'import' | 'map';
  const resolveInspectorTab = (raw?: string): InspectorTabId => {
    if (raw === 'raw' || raw === 'quarantine' || raw === 'map') return raw;
    if (raw === 'import' && canManageSmdr) return raw;
    return 'stream';
  };
  const subTab = resolveInspectorTab(routeTab);
  const siteId = siteFilter === 'all' ? undefined : Number(siteFilter);
  const [loadedTab, setLoadedTab] = useState<InspectorTabId | null>(null);
  const [loadedSite, setLoadedSite] = useState<string | null>(null);
  const [failedPage, setFailedPage] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [revision, setRevision] = useState(0);
  const [pagination, setPagination] = useState<QuarantinePage>({ page: 1, pages: 1, total: 0, unresolved: 0 });
  const [errors, setErrors] = useState<QuarantineError[]>([]);
  const [rawRecords, setRawRecords] = useState<RawRecord[]>([]);
  const [profiles, setProfiles] = useState<ProfileSpec[]>([]);
  const [controllers, setControllers] = useState<ControllerOption[]>([]);
  const [selectedProfile, setSelectedProfile] = useState('mivb_level2_207');
  const [rawInspectProfile, setRawInspectProfile] = useState<string>('');
  const [reprocessProfile, setReprocessProfile] = useState('auto');
  const [selectedRawId, setSelectedRawId] = useState<number | null>(null);
  const [hoverField, setHoverField] = useState<string | null>(null);
  const [pasteContent, setPasteContent] = useState('');
  const [decision, setDecision] = useState<{ item: QuarantineError; post: boolean } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<QuarantineError[] | null>(null);
  const { confirmLeave } = useConfirmUnsavedChanges();
  useUnsavedChanges(Boolean(pasteContent), 'smdr-paste');
  const [importPbxId, setImportPbxId] = useState('');
  const [importScopeMode, setImportScopeMode] = useState<'auto' | 'year' | 'range'>('auto');
  const [importYear, setImportYear] = useState(() => String(localYear()));
  const [importStartDate, setImportStartDate] = useState('');
  const [importEndDate, setImportEndDate] = useState('');
  const [reprocessScopeMode, setReprocessScopeMode] = useState<'persisted' | 'year' | 'range'>('persisted');
  const [reprocessYear, setReprocessYear] = useState(() => String(localYear()));
  const [reprocessStartDate, setReprocessStartDate] = useState('');
  const [reprocessEndDate, setReprocessEndDate] = useState('');
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [discrepancyLoading, setDiscrepancyLoading] = useState(false);
  const [discrepancyReport, setDiscrepancyReport] = useState<{
    uncommittedSpoolFindings: Array<{
      pbxId: number;
      entryId: string;
      fileName: string;
      issue: keyof typeof recoveryIssues;
    }>;
    outOfRangeTariffCharges: Array<{
      pbxId: number;
      logicalCallId: number;
      billingPeriodId: number | null;
      periodCode: string | null;
      touchesLockedPeriod: boolean;
      startedAt: string;
      subscriberChargeCentavos: number;
      reason: string;
      rawRecordIds: number[];
      legIds: number[];
      sources: Array<{ sourceType: string | null; sourceFile: string | null }>;
    }>;
    reprocessedQuarantineImports: Array<{
      errorId: number;
      resolutionStatus: string;
      pbxId: number;
      sourceType: string;
      sourceFile: string | null;
      rawRecordId: number;
      supersededByRawRecordId: number | null;
      legId: number | null;
      logicalCallId: number | null;
      billingPeriodId: number | null;
      periodCode: string | null;
      touchesLockedPeriod: boolean;
      resolutionNote: string | null;
    }>;
    possibleCrossFileDuplicates: Array<{
      pbxId: number;
      startedAt: string;
      callIdentifier: string | null;
      touchesLockedPeriod: boolean;
      hasPendingReview: boolean;
      occurrences: Array<{
        kind: string;
        sourceFile: string | null;
        rawRecordId: number;
        legId: number | null;
        logicalCallId: number | null;
        periodCode: string | null;
      }>;
    }>;
  } | null>(null);

  const [streamRefreshKey, setStreamRefreshKey] = useState(0);
  const [burstSending, setBurstSending] = useState(false);

  const loadSequence = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const rawGridRef = useRef<HTMLDivElement | null>(null);
  const burstTimerRef = useRef<number | null>(null);
  const auditAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  function clearAudit() {
    auditAbortRef.current?.abort();
    auditAbortRef.current = null;
    setDiscrepancyLoading(false);
    setDiscrepancyReport(null);
  }

  async function loadData(page = pagination.page, feedback = '') {
    clearAudit();
    setDecision(null);
    setDeleteTarget(null);
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    const sequence = ++loadSequence.current;
    setLoading(true);
    setErrorMsg(feedback);
    const view = subTab === 'quarantine' || subTab === 'raw' ? subTab : 'summary';
    const query = new URLSearchParams({ page: String(page), view });
    if (siteId) query.set('siteId', String(siteId));
    try {
      const [errRes, profRes] = await Promise.all([
        apiFetch<{ errors: QuarantineError[]; rawRecords: RawRecord[]; pagination: QuarantinePage; controllers: ControllerOption[] }>(`/api/v1/smdr/errors?${query}`, { signal: controller.signal }),
        subTab === 'import' ? null : apiFetch<{ profiles: ProfileSpec[] }>('/api/v1/smdr/profiles', { signal: controller.signal }),
      ]);
      if (controller.signal.aborted || sequence !== loadSequence.current) return;
      setErrors(errRes.errors);
      setPagination(errRes.pagination);
      setRawRecords(errRes.rawRecords);
      if (profRes) setProfiles(profRes.profiles);
      setLoadedTab(subTab);
      setFailedPage(null);
      setLoadedSite(siteFilter);
      setControllers(errRes.controllers);
      setSelectedRawId((prev) =>
        prev && errRes.rawRecords.some((r) => r.id === prev) ? prev : errRes.rawRecords[0]?.id ?? null
      );
      setImportPbxId(previous => {
        if (errRes.controllers.some(c => String(c.id) === previous)) return previous;
        // A site change must never redirect an existing paste to a new PBX.
        return errRes.controllers.length === 1 && !pasteContent ? String(errRes.controllers[0].id) : '';
      });
    } catch (err) {
      if (!controller.signal.aborted && sequence === loadSequence.current) {
        setFailedPage(page);
        setLoadedSite(null);
        setErrors([]);
        setRawRecords([]);
        setControllers([]);
        const reason = err instanceof Error ? err.message : 'Unable to load SMDR inspector records';
        setErrorMsg([feedback, reason].filter(Boolean).join(' '));
      }
    } finally {
      if (loadAbortRef.current === controller) loadAbortRef.current = null;
      if (sequence === loadSequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    setFailedPage(null);
    setErrorMsg('');
    clearAudit();
    setDecision(null);
    setDeleteTarget(null);
    setNotice('');
    setRawInspectProfile('');
    setHoverField(null);
    if (subTab !== 'stream') void loadData(1);
    return () => {
      loadSequence.current++;
      loadAbortRef.current?.abort();
      loadAbortRef.current = null;
    };
  }, [subTab, siteFilter]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (burstTimerRef.current !== null) window.clearTimeout(burstTimerRef.current);
      loadAbortRef.current?.abort();
      auditAbortRef.current?.abort();
    };
  }, []);

  // Refresh the current selection after writes, even if the operator navigated
  // to a different site or page while the request was in flight.
  useEffect(() => {
    if (revision && subTab !== 'stream') void loadData(loadedSite === siteFilter ? pagination.page : 1);
  }, [revision]);

  const dataReady = !loading && loadedSite === siteFilter && loadedTab === subTab;

  useLayoutEffect(() => {
    if (subTab !== 'raw' || !dataReady) return;
    const el = rawGridRef.current;
    if (!el) return;

    const syncHeight = () => {
      if (window.innerWidth < 1024) {
        el.style.removeProperty('--raw-panel-height');
        return;
      }
      const sidebar = document.querySelector<HTMLElement>('[data-app-sidebar="desktop"]');
      const marginBottom = sidebar ? parseFloat(getComputedStyle(sidebar).marginBottom) || 14 : 14;
      const targetBottom = window.innerHeight - marginBottom;
      let docTop = 0;
      let node: HTMLElement | null = el;
      while (node) {
        docTop += node.offsetTop;
        node = node.offsetParent as HTMLElement | null;
      }
      const nextHeight = Math.max(420, Math.floor(targetBottom - docTop));
      el.style.setProperty('--raw-panel-height', `${nextHeight}px`);
    };

    syncHeight();
    const observer = new ResizeObserver(syncHeight);
    const root = el.closest<HTMLElement>('[data-inspector-root]') ?? el.parentElement;
    if (root) observer.observe(root);
    const header = root?.firstElementChild;
    if (header) observer.observe(header);
    window.addEventListener('resize', syncHeight);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', syncHeight);
    };
  }, [subTab, dataReady, notice, errorMsg]);

  async function handleEmitBurst() {
    if (burstSending) return;
    setBurstSending(true);
    setNotice('');
    setErrorMsg('');
    try {
      const res = await apiFetch<{ sentCount: number; activeSockets: number }>('/api/v1/simulator/burst', {
        method: 'POST',
        body: JSON.stringify({ fragmented: false }),
      });
      if (!mountedRef.current) return;
      setNotice(
        res.activeSockets > 0
          ? `Sent ${res.sentCount} sample SMDR records over live TCP stream.`
          : `No active TCP collector sockets connected to simulator port.`
      );
      if (burstTimerRef.current !== null) window.clearTimeout(burstTimerRef.current);
      burstTimerRef.current = window.setTimeout(() => {
        burstTimerRef.current = null;
        if (!mountedRef.current) return;
        setStreamRefreshKey((key) => key + 1);
        onAlertsChanged?.();
      }, 250);
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Failed to emit sample SMDR burst');
      }
    } finally {
      if (mountedRef.current) setBurstSending(false);
    }
  }

  function buildImportScope(): { ok: true; payload: { importYear?: number; startDate?: string; endDate?: string } } | { ok: false; error: string } {
    if (importScopeMode === 'year') {
      const y = Number(importYear);
      if (!/^\d{4}$/.test(importYear) || y < 2000 || y > 2100) {
        return { ok: false, error: 'Enter a valid 4-digit import year (2000–2100).' };
      }
      return { ok: true, payload: { importYear: y } };
    }
    if (importScopeMode === 'range') {
      if (!importStartDate || !importEndDate) {
        return { ok: false, error: 'Select both a start date and end date for historical range import.' };
      }
      if (importStartDate > importEndDate) {
        return { ok: false, error: 'Historical start date must be on or before end date.' };
      }
      return { ok: true, payload: { startDate: importStartDate, endDate: importEndDate } };
    }
    return { ok: true, payload: {} };
  }

  function buildReprocessScope(): { ok: true; payload: { importYear?: number; startDate?: string; endDate?: string } } | { ok: false; error: string } {
    if (reprocessScopeMode === 'year') {
      const y = Number(reprocessYear);
      if (!Number.isInteger(y) || y < 2000 || y > 2100) {
        return { ok: false, error: 'Enter a valid 4-digit reprocess year (2000–2100).' };
      }
      return { ok: true, payload: { importYear: y } };
    }
    if (reprocessScopeMode === 'range') {
      if (!reprocessStartDate || !reprocessEndDate) {
        return { ok: false, error: 'Select both a start date and end date for reprocessing.' };
      }
      if (reprocessStartDate > reprocessEndDate) {
        return { ok: false, error: 'Reprocess start date must be on or before end date.' };
      }
      return { ok: true, payload: { startDate: reprocessStartDate, endDate: reprocessEndDate } };
    }
    return { ok: true, payload: {} };
  }

  const destination = controllers.find(c => String(c.id) === importPbxId);
  const canImport = dataReady && !busy && !!destination;

  async function submitImport(file?: File) {
    if (!canImport) return;
    setNotice('');
    setErrorMsg('');
    if (file && file.size > IMPORT_LIMIT) {
      setErrorMsg(uploadLimitMessage(IMPORT_LIMIT));
      return;
    }
    const scope = buildImportScope();
    if (!scope.ok) {
      setErrorMsg(scope.error);
      return;
    }
    const target = { pbxId: destination.id, expectedRevision: destination.configRevision, siteId, ...scope.payload };
    const fields = new FormData();
    if (file) {
      for (const [key, value] of Object.entries(target)) {
        if (value !== undefined) fields.append(key, String(value));
      }
      fields.append('file', file);
    }
    clearAudit();
    setBusy(true);
    try {
      const res = await apiFetch<{ imported: number; quarantined: number; skippedDuplicateFile: boolean; acknowledgementPending?: boolean }>(
        '/api/v1/smdr/import', {
          method: 'POST',
          body: file ? fields : JSON.stringify({ ...target, content: pasteContent }),
        }
      );
      if (!mountedRef.current) return;
      const result = res.skippedDuplicateFile
        ? 'Duplicate import skipped. These records and dates were already processed.'
        : `${file?.name ?? 'Import complete'} · ${res.imported} parsed, ${res.quarantined} quarantined.`;
      setNotice(res.acknowledgementPending
        ? result + ' Disk acknowledgment pending. Check spool storage and recovery status before uploading again.'
        : result);
      if (!file) setPasteContent('');
      setRevision(n => n + 1);
      onAlertsChanged?.();
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof ApiError && err.status < 500
          ? err.message
          : 'Import could not be confirmed. Check the quarantine and recovery audit before retrying.');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  function reviewedSelection(errorIds: number[]) {
    const selected = new Set(errorIds);
    const expectedRevisions = Object.fromEntries(errors.filter(e => selected.has(e.id)).map(e => [e.id, e.revision]));
    return { errorIds, siteId, expectedRevisions };
  }

  async function handleReprocess(errorIds: number[], acceptOverlapDuplicate = false) {
    if (!dataReady || busy || !errorIds.length) return;
    setNotice('');
    setErrorMsg('');
    const scope = acceptOverlapDuplicate ? { ok: true, payload: {} } as const : buildReprocessScope();
    if (!scope.ok) {
      setErrorMsg(scope.error);
      return;
    }
    clearAudit();
    setBusy(true);
    try {
      const res = await apiFetch<{ resolved: number; stillFailing: number }>('/api/v1/smdr/reprocess', {
        method: 'POST',
        body: JSON.stringify({
          ...reviewedSelection(errorIds), acceptOverlapDuplicate,
          overrideProfileCode: acceptOverlapDuplicate ? undefined : reprocessProfile,
          ...scope.payload,
        }),
      });
      if (!mountedRef.current) return;
      setNotice(acceptOverlapDuplicate
        ? res.resolved ? 'Repeat call posted.' : 'Repeat call still held. Review the reason in the queue.'
        : `Reprocessed ${errorIds.length} · ${res.resolved} resolved, ${res.stillFailing} still failing.`);
      setRevision(n => n + 1);
      onAlertsChanged?.();
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Reprocessing failed');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleDismissOverlap(errId: number) {
    if (!dataReady || busy) return;
    setNotice('');
    setErrorMsg('');
    clearAudit();
    setBusy(true);
    try {
      const res = await apiFetch<{ dismissed: number; skipped: number }>('/api/v1/smdr/quarantine/dismiss', {
        method: 'POST',
        body: JSON.stringify(reviewedSelection([errId])),
      });
      if (!mountedRef.current) return;
      setNotice(res.dismissed ? 'Dismissed duplicate without posting.' : 'This duplicate has already been reviewed.');
      setRevision(n => n + 1);
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Dismiss failed');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleDeleteQuarantine(items: QuarantineError[]) {
    if (!dataReady || busy || !items.length) return;
    const sequence = loadSequence.current;
    setNotice('');
    setErrorMsg('');
    clearAudit();
    setBusy(true);
    try {
      const res = await apiFetch<{
        deleted: number;
        unresolvedDeleted: number;
        deletedRaw: number;
        preservedRaw: number;
      }>('/api/v1/smdr/quarantine/delete', {
        method: 'POST',
        body: JSON.stringify({
          siteId, errorIds: items.map(e => e.id),
          expectedRevisions: Object.fromEntries(items.map(e => [e.id, e.revision])),
        }),
      });
      if (!mountedRef.current) return;
      const base = `Deleted ${res.deleted} quarantined record${res.deleted === 1 ? '' : 's'}.`;
      setNotice(
        res.preservedRaw > 0
          ? `${base} Retained ${res.preservedRaw} raw capture${res.preservedRaw === 1 ? '' : 's'} linked to call records or other errors.`
          : base
      );
      setRevision(n => n + 1);
      onAlertsChanged?.();
    } catch (err) {
      if (!mountedRef.current) return;
      const uncertain = !(err instanceof ApiError) || err.status >= 500 || err.status === 408;
      if (uncertain) onAlertsChanged?.();
      if (sequence !== loadSequence.current) {
        setRevision(n => n + 1);
        return;
      }
      if (uncertain || err.status === 409) {
        const message = uncertain
          ? 'Deletion could not be confirmed. Check the refreshed quarantine list before trying again.'
          : err.message;
        await loadData(pagination.page, message);
      } else {
        setErrorMsg(err.message);
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  async function handleRunDiscrepancyAudit() {
    auditAbortRef.current?.abort();
    const controller = new AbortController();
    auditAbortRef.current = controller;
    setDiscrepancyReport(null);
    setDiscrepancyLoading(true);
    setErrorMsg('');
    try {
      const report = await apiFetch<NonNullable<typeof discrepancyReport>>('/api/v1/smdr/discrepancies', {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setDiscrepancyReport(report);
    } catch (err) {
      if (!controller.signal.aborted) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to run read-only discrepancy audit');
      }
    } finally {
      if (auditAbortRef.current === controller) {
        auditAbortRef.current = null;
        setDiscrepancyLoading(false);
      }
    }
  }

  // Interrupted captures and incomplete files require individual review.
  const openIds = errors.filter((e) =>
    !e.resolved &&
    !['OVERLAP_DUPLICATE_REVIEW', 'INCOMPLETE_IMPORT_BATCH', 'INTERRUPTED_TCP_RECORD', 'AMBIGUOUS_LINE_BREAK'].includes(e.error_code) &&
    (e.error_code !== 'MISSING_IMPORT_METADATA' || reprocessScopeMode !== 'persisted')
  ).map((e) => e.id);

  const activeSpec = profiles.find((p) => p.code === selectedProfile) ?? profiles[0] ?? null;
  const selectedRaw = rawRecords.find((r) => r.id === selectedRawId) ?? rawRecords[0] ?? null;
  const { copied: copiedRaw, copy: copyRaw } = useClipboardFeedback(subTab === 'raw' && dataReady ? selectedRaw : null);
  const inspectProfileCode =
    rawInspectProfile || selectedRaw?.detected_profile || selectedProfile;
  const inspectSpec =
    profiles.find((p) => p.code === inspectProfileCode) ?? activeSpec;
  const hoveredSpec = inspectSpec?.fields.find((f) => f.name === hoverField) ?? null;

  const unresolvedCount = loadedSite === siteFilter ? pagination.unresolved : 0;

  return (
    <div className="space-y-5" data-inspector-root>
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            SMDR Inspector &amp; Parser Diagnostics
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Live collector verification, fixed-width field inspection, and quarantine recovery
          </p>
        </div>

        <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy || (subTab !== 'stream' && loading)}
            onClick={() => {
              if (subTab === 'stream') setStreamRefreshKey((key) => key + 1);
              else void loadData(failedPage ?? pagination.page);
            }}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0"
          >
            <RefreshCw aria-hidden="true" className={`w-3.5 h-3.5 ${subTab !== 'stream' && loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Tabs
          idPrefix="smdr-inspector"
          ariaLabel="SMDR Inspector sections"
          value={subTab}
          onChange={onRouteTabChange}
          items={[
            { id: 'stream', label: 'Live Verification' },
            { id: 'raw', label: 'Raw vs Parsed' },
            { id: 'quarantine', label: `Quarantine${unresolvedCount > 0 ? ` (${unresolvedCount})` : ''}` },
            ...(canManageSmdr ? [{ id: 'import' as const, label: 'Import Capture' }] : []),
            { id: 'map', label: 'Field Offset Map' },
          ]}
        />
        <WorkspaceFeedback notice={notice} error={errorMsg}
          errorAction={failedPage !== null && !loading && (
            <button type="button" className="glass-btn-secondary rounded-xl px-3 py-2" onClick={() => void loadData(failedPage)}>
              Retry
            </button>
          )} />
      </div>

      <div
        id={getTabPanelId('smdr-inspector', subTab)}
        role="tabpanel"
        aria-labelledby={getTabId('smdr-inspector', subTab)}
        className="space-y-5"
      >
      {subTab !== 'stream' && !dataReady && (loading || failedPage === null) && (
        <p role="status" className="glass-panel rounded-[18px] p-5 text-xs">Loading inspector data…</p>
      )}

      {subTab === 'raw' && dataReady && (
        <div
          ref={rawGridRef}
          className="grid grid-cols-1 lg:grid-cols-12 gap-4 ui-view-enter lg:h-[var(--raw-panel-height)] lg:min-h-[420px] lg:-mb-[14px]"
        >
          <div className="lg:col-span-4 glass-panel rounded-[18px] overflow-hidden flex flex-col min-h-0">
            <div className="px-4 py-3 border-b border-[var(--glass-line)] flex items-center justify-between shrink-0">
              <h2 className="text-sm font-semibold">Recent Raw Captures</h2>
              <span className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">{rawRecords.length} lines</span>
            </div>
            <div className="max-h-[540px] lg:max-h-none lg:flex-1 min-h-0 overflow-y-auto divide-y divide-[var(--glass-line)] text-xs">
              {rawRecords.length === 0 ? (
                <div className="p-6 text-center text-slate-500 dark:text-slate-400">
                  No raw SMDR captures recorded yet.
                </div>
              ) : (
                rawRecords.map((r) => {
                  const selected = selectedRaw?.id === r.id;
                  return (
                    <button
                      key={r.id}
                      aria-pressed={selected}
                      type="button"
                      onClick={() => {
                        setSelectedRawId(r.id);
                        setRawInspectProfile('');
                        setHoverField(null);
                      }}
                      style={selected ? { backgroundColor: 'var(--accent-soft)' } : undefined}
                      className={`w-full text-left px-4 py-2.5 space-y-1 transition-colors ${
                        selected ? 'text-slate-950 dark:text-white' : 'hover:bg-[var(--glass-hover)]'
                      }`}
                    >
                      <div className="flex items-center justify-between font-mono text-[11px] text-slate-600 dark:text-slate-400">
                        <span className="min-w-0 [overflow-wrap:anywhere] font-semibold text-slate-900 dark:text-slate-100">
                          #{r.id} · {r.pbx_name}
                        </span>
                        <span className="shrink-0 ml-2">{r.record_length} chars</span>
                      </div>
                      <div className="text-[11px] font-mono truncate text-slate-700 dark:text-slate-300">
                        {r.raw_text}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          <div className="lg:col-span-8 min-w-0 glass-panel rounded-[18px] p-5 flex flex-col gap-4 min-h-0 lg:overflow-y-auto">
            {!selectedRaw ? (
              <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                Select a raw SMDR capture from the left to inspect its byte-level field breakdown.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3 shrink-0">
                  <div>
                    <h2 className="text-sm [overflow-wrap:anywhere] font-semibold text-slate-900 dark:text-slate-100">
                      Capture #{selectedRaw.id} · {selectedRaw.pbx_name} ({selectedRaw.record_length} chars)
                    </h2>
                    <div className="text-xs text-slate-600 dark:text-slate-400 font-mono mt-0.5">
                      Profile: {selectedRaw.detected_profile || 'unmatched'} · Status: {selectedRaw.parse_status} ·{' '}
                      {formatServerTime(selectedRaw.received_at)}
                    </div>
                  </div>
                  <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
                    <select
                      aria-label="Inspect raw capture using profile"
                      value={inspectSpec?.code ?? ''}
                      onChange={(e) => {
                        setRawInspectProfile(e.target.value);
                        setHoverField(null);
                      }}
                      className="glass-input max-w-full min-w-0 px-2.5 py-1.5 text-xs rounded-[11px]"
                    >
                      {profiles.map((p) => (
                        <option key={p.code} value={p.code}>
                          Layout: {p.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => {
                        setErrorMsg('');
                        void copyRaw(selectedRaw.raw_text, () => setErrorMsg('Copy to clipboard unavailable.'));
                      }}
                      className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px]"
                    >
                      {copiedRaw ? <Check aria-hidden="true" className="w-3.5 h-3.5 text-emerald-600" /> : <Copy aria-hidden="true" className="w-3.5 h-3.5" />}
                      <span aria-live="polite">{copiedRaw ? 'Copied' : 'Copy Raw Line'}</span>
                    </button>
                  </div>
                </div>

                {selectedRaw.error_code && (
                  <div className="glass-subsurface border border-amber-500/30 rounded-[12px] px-3 py-2 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2 shrink-0">
                    <span>
                      <strong>{selectedRaw.error_code}:</strong> {selectedRaw.error_message}
                    </span>
                    {inspectSpec?.code !== 'mivb_level2_207' && (
                      <button
                        type="button"
                        onClick={() => {
                          setRawInspectProfile('mivb_level2_207');
                          setHoverField(null);
                        }}
                        className="glass-btn-secondary px-2.5 py-1 text-[11px] font-medium rounded-[9px]"
                      >
                        Preview MiVB Native Level 2
                      </button>
                    )}
                  </div>
                )}

                {selectedRaw.raw_text.length > RAW_PREVIEW_LIMIT && (
                  <p className="text-xs">Showing the first {RAW_PREVIEW_LIMIT} characters. Copy Raw Line copies the full capture.</p>
                )}
                {(() => {
                  const raw = selectedRaw.raw_text.slice(0, RAW_PREVIEW_LIMIT);
                  const ruler = buildByteRuler(raw.length);
                  return (
                    <div tabIndex={0} role="region" aria-label="Raw capture with one-based byte ruler" className="raw-smdr-block shrink-0">
                      <div aria-hidden="true" className="text-slate-600 dark:text-slate-400 select-none leading-tight">
                        {ruler.hundreds && <div>{ruler.hundreds}</div>}
                        <div>{ruler.tens}</div>
                        <div>{ruler.ones}</div>
                      </div>
                      <div className="mt-1 text-slate-900 dark:text-slate-100">
                        {hoveredSpec && hoveredSpec.start < raw.length ? (
                          <>
                            <span>{raw.slice(0, hoveredSpec.start)}</span>
                            <span className="raw-smdr-mark">
                              {raw.slice(hoveredSpec.start, Math.min(raw.length, hoveredSpec.end))}
                            </span>
                            <span>{raw.slice(Math.min(raw.length, hoveredSpec.end))}</span>
                          </>
                        ) : (
                          raw
                        )}
                      </div>
                    </div>
                  );
                })()}

                {inspectSpec && (
                  <div tabIndex={0} role="region" aria-label="SMDR extracted field slices table" className="overflow-x-auto overflow-y-auto max-h-72 lg:max-h-none lg:flex-1 lg:min-h-36">
                    <table className="w-full text-xs">
                      <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b sticky top-0">
                        <tr>
                          <th className="text-left px-3 py-2 font-medium">Field</th>
                          <th className="text-right px-3 py-2 font-medium">Bytes (1-based)</th>
                          <th className="text-left px-3 py-2 font-medium">Extracted Slice</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--glass-line)]">
                        {inspectSpec.fields.map((f) => {
                          const sliceVal = selectedRaw.raw_text.slice(f.start, f.end);
                          const active = hoverField === f.name;
                          return (
                            <tr
                              key={f.name}
                              onMouseEnter={() => setHoverField(f.name)}
                              onMouseLeave={() => setHoverField(null)}
                              onClick={() => setHoverField(f.name)}
                              className={`cursor-pointer ${active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--glass-hover)]'}`}
                            >
                              <td className="px-3 py-1.5 font-medium">
                                <button type="button" className="text-left" onFocus={() => setHoverField(f.name)}
                                  onBlur={() => setHoverField(null)}>{f.label}</button>
                              </td>
                              <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                {f.start + 1}–{f.end}
                              </td>
                              <td className="px-3 py-1.5 font-mono text-slate-900 dark:text-slate-100">
                                {sliceVal.trim() || <span className="text-slate-400">(blank)</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      {subTab === 'quarantine' && dataReady && (
        <div className="glass-panel rounded-[18px] overflow-hidden ui-view-enter">
          <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
            <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold">Quarantined SMDR Records</h2>
              {siteId && (
                <button type="button" className="glass-btn-secondary px-2 py-1 text-xs"
                  onClick={onShowAllSites}>
                  Show all sites
                </button>
              )}
            </div>
            <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2 text-xs">
              {canManageSmdr && (
                <fieldset disabled={busy} className="flex min-w-0 max-w-full flex-wrap items-center gap-2">
                  <span className="text-slate-600 dark:text-slate-400">Reprocess profile</span>
                  <select
                    aria-label="Reprocess profile"
                    value={reprocessProfile}
                    onChange={(e) => setReprocessProfile(e.target.value)}
                    className="glass-input max-w-full min-w-0 px-2.5 py-1 rounded-[11px]"
                  >
                    <option value="auto">Auto-Detect (90–207 chars)</option>
                    {profiles.map((p) => (
                      <option key={p.code} value={p.code}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="Reprocess historical year scope"
                    value={reprocessScopeMode}
                    onChange={(e) => setReprocessScopeMode(e.target.value as 'persisted' | 'year' | 'range')}
                    className="glass-input max-w-full min-w-0 px-2.5 py-1 rounded-[11px]"
                  >
                    <option value="persisted">Year: Keep Saved / Receipt</option>
                    <option value="year">Override Year</option>
                    <option value="range">Override Date Range</option>
                  </select>
                  {reprocessScopeMode === 'year' && (
                    <input
                      type="number"
                      min={2000}
                      max={2100}
                      aria-label="Reprocess year"
                      value={reprocessYear}
                      onChange={(e) => setReprocessYear(e.target.value)}
                      className="glass-input w-20 px-2 py-1 rounded-[11px] font-mono tabular-nums"
                    />
                  )}
                  {reprocessScopeMode === 'range' && (
                    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
                      <input
                        type="date"
                        aria-label="Reprocess start date"
                        value={reprocessStartDate}
                        onChange={(e) => setReprocessStartDate(e.target.value)}
                        className="glass-input max-w-full min-w-0 px-2 py-1 rounded-[11px] font-mono"
                      />
                      <span className="text-slate-500">to</span>
                      <input
                        type="date"
                        aria-label="Reprocess end date"
                        value={reprocessEndDate}
                        onChange={(e) => setReprocessEndDate(e.target.value)}
                        className="glass-input max-w-full min-w-0 px-2 py-1 rounded-[11px] font-mono"
                      />
                    </div>
                  )}
                </fieldset>
              )}
              {canManageSmdr && (
                <button
                  type="button"
                  onClick={handleRunDiscrepancyAudit}
                  disabled={busy || discrepancyLoading}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[11px] font-medium whitespace-nowrap"
                >
                  <span>{discrepancyLoading ? 'Auditing…' : 'Discrepancy Audit · All sites'}</span>
                </button>
              )}
              {canManageSmdr && openIds.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleReprocess(openIds)}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[11px] font-medium whitespace-nowrap"
                >
                  <RefreshCw aria-hidden="true" className="w-3 h-3" />
                  <span>Reprocess Eligible on This Page ({openIds.length})</span>
                </button>
              )}
              {canManageSmdr && errors.length > 0 && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setDeleteTarget(errors)}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[11px] font-medium whitespace-nowrap text-rose-700 dark:text-rose-300"
                >
                  <Trash2 aria-hidden="true" className="w-3 h-3" />
                  <span>Delete Page ({errors.length})</span>
                </button>
              )}
            </div>
          </div>
          {pagination.pages > 1 && (
            <nav aria-label="Quarantine pages" className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--glass-line)] px-4 py-2 text-xs">
              <span>{pagination.unresolved.toLocaleString()} open · {pagination.total.toLocaleString()} total</span>
              <div className="flex items-center gap-3">
                <button type="button" disabled={busy || loading || pagination.page <= 1}
                  onClick={() => void loadData(pagination.page - 1)}
                  className="glass-btn-secondary rounded-lg px-3 py-1 disabled:opacity-50">Previous</button>
                <span aria-live="polite">Page {pagination.page} of {pagination.pages}</span>
                <button type="button" disabled={busy || loading || pagination.page >= pagination.pages}
                  onClick={() => void loadData(pagination.page + 1)}
                  className="glass-btn-secondary rounded-lg px-3 py-1 disabled:opacity-50">Next</button>
              </div>
            </nav>
          )}
          <div className="divide-y divide-[var(--glass-line)] text-xs">
            {errors.length === 0 ? (
              <div className="p-6 text-center text-slate-500 dark:text-slate-400">No quarantined SMDR records.</div>
            ) : (
              errors.map((err) => {
                const isOverlapReview = err.error_code === 'OVERLAP_DUPLICATE_REVIEW';
                const resolvedLabel =
                  err.resolution_status === 'superseded'
                    ? 'Superseded'
                    : err.resolution_status === 'dismissed'
                      ? 'Dismissed'
                      : err.resolution_status === 'accepted_repeat'
                        ? 'Accepted Repeat'
                        : 'Resolved';
                return (
                  <div key={err.id} className="p-4 space-y-2 [overflow-wrap:anywhere]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold [overflow-wrap:anywhere]">
                        {err.pbx_name} · {err.error_code} · Length {err.record_length} chars
                        {err.import_year ? ` · Import Year ${err.import_year}` : ''}
                        {err.import_start_date && err.import_end_date
                          ? ` · Range ${err.import_start_date}..${err.import_end_date}`
                          : ''}
                      </div>
                      <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2">
                        {err.resolved ? (
                          <span className="text-emerald-700 dark:text-emerald-400 font-medium">{resolvedLabel}</span>
                        ) : canManageSmdr ? (
                          isOverlapReview ? (
                            <>
                              <button
                                type="button"
                                disabled={busy} onClick={() => setDecision({ item: err, post: true })}
                                className="glass-btn-primary inline-flex items-center gap-1 px-2.5 py-1 rounded-[11px] font-medium"
                              >
                                <Check aria-hidden="true" className="w-3 h-3" />
                                <span>Accept Repeat Call</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy} onClick={() => setDecision({ item: err, post: false })}
                                className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-[11px] font-medium"
                              >
                                <span>Dismiss Duplicate</span>
                              </button>
                            </>
                          ) : err.error_code === 'MISSING_IMPORT_METADATA' && reprocessScopeMode === 'persisted' ? (
                            <span>Select a year or date range to retry</span>
                          ) : err.error_code === 'AMBIGUOUS_LINE_BREAK' ? (
                            <span>Import a corrected copy to retry</span>
                          ) : (
                            <button
                              type="button"
                              disabled={busy} onClick={() => handleReprocess([err.id])}
                              className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-[11px] font-medium"
                            >
                              <RefreshCw aria-hidden="true" className="w-3 h-3" />
                              <span>Reprocess</span>
                            </button>
                          )
                        ) : (
                          <span className="text-amber-700 dark:text-amber-300 font-medium">Open</span>
                        )}
                        {canManageSmdr && (
                          <button
                            type="button"
                            disabled={busy}
                            aria-label={`Delete quarantine record ${err.id}`}
                            onClick={() => setDeleteTarget([err])}
                            className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-[11px] font-medium text-rose-700 dark:text-rose-300"
                          >
                            <Trash2 aria-hidden="true" className="w-3 h-3" />
                            <span>Delete</span>
                          </button>
                        )}
                      </div>
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">{err.error_message}</div>
                    {err.resolution_note && (
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium">
                        {err.resolution_note}
                      </div>
                    )}
                    <pre tabIndex={0} aria-label={`Quarantine capture ${err.id}`} className="raw-smdr-block text-amber-700 dark:text-amber-300">{err.raw_text}</pre>
                  </div>
                );
              })
            )}
          </div>
          {discrepancyReport && (
            <div className="border-t border-[var(--glass-line)] p-4 space-y-3 bg-[var(--glass-subsurface)] text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold">
                  Billing and recovery audit · All sites · Read only
                </div>
                <button
                  type="button"
                  onClick={clearAudit}
                  className="text-slate-500 hover:text-slate-900 dark:hover:text-slate-100"
                >
                  Close
                </button>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="glass-panel rounded-[12px] p-3">
                  <div className="text-slate-500 dark:text-slate-400">Out-of-Range Tariff Charges</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {discrepancyReport.outOfRangeTariffCharges.length}
                  </div>
                </div>
                <div className="glass-panel rounded-[12px] p-3">
                  <div className="text-slate-500 dark:text-slate-400">Reprocessed Quarantine Imports</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {discrepancyReport.reprocessedQuarantineImports.length}
                  </div>
                </div>
                <div className="glass-panel rounded-[12px] p-3">
                  <div className="text-slate-500 dark:text-slate-400">Possible Cross-File Duplicates</div>
                  <div className="text-base font-bold tabular-nums mt-0.5">
                    {discrepancyReport.possibleCrossFileDuplicates.length}
                  </div>
                </div>
              </div>
              {discrepancyReport.uncommittedSpoolFindings.length > 0 && (
                <details className="glass-panel rounded-[12px] p-3">
                  <summary className="cursor-pointer font-semibold">
                    Pending SMDR captures ({discrepancyReport.uncommittedSpoolFindings.length})
                  </summary>
                  <ul className="mt-2 max-h-60 overflow-auto divide-y divide-[var(--glass-line)]">
                    {discrepancyReport.uncommittedSpoolFindings.map((item) => (
                      <li key={`${item.fileName}-${item.entryId}`} className="py-2">
                        PBX #{item.pbxId} · {recoveryIssues[item.issue]}
                        <div className="font-mono break-all">{item.fileName} · {item.entryId}</div>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              {discrepancyReport.outOfRangeTariffCharges.map((item) => (
                <div key={`oor-${item.logicalCallId}`} className="glass-panel rounded-[12px] p-2.5 space-y-1">
                  <div className="font-medium">
                    Out-of-Range Call #{item.logicalCallId} · PBX #{item.pbxId} · Period{' '}
                    {item.periodCode ?? item.billingPeriodId ?? 'N/A'}
                    {item.touchesLockedPeriod ? ' (Locked — review before adjustment)' : ''}
                  </div>
                  <div className="text-slate-600 dark:text-slate-400">{item.reason}</div>
                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    Raw IDs: [{item.rawRecordIds.join(', ')}] · Leg IDs: [{item.legIds.join(', ')}] · Sources:{' '}
                    {item.sources.map((s) => s.sourceFile || s.sourceType || 'unknown').join(', ')}
                  </div>
                </div>
              ))}
              {discrepancyReport.possibleCrossFileDuplicates.map((dup, idx) => (
                <div key={`dup-${idx}`} className="glass-panel rounded-[12px] p-2.5 space-y-1">
                  <div className="font-medium">
                    Possible Cross-File Duplicate · PBX #{dup.pbxId} · {dup.startedAt.slice(0, 10)}
                    {dup.callIdentifier ? ` · Call ID ${dup.callIdentifier}` : ''}
                    {dup.touchesLockedPeriod ? ' · Touches Locked Period' : ''}
                  </div>
                  <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                    {dup.occurrences
                      .map(
                        (o) =>
                          `${o.kind} (${o.sourceFile ?? 'import'} raw#${o.rawRecordId}${
                            o.legId ? `/leg#${o.legId}` : ''
                          }${o.logicalCallId ? `/call#${o.logicalCallId}` : ''}${
                            o.periodCode ? `/period:${o.periodCode}` : ''
                          })`
                      )
                      .join(' | ')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === 'stream' && (
        <SmdrLiveVerification
          key={siteFilter}
          siteFilter={siteFilter}
          refreshKey={streamRefreshKey}
          canManageSmdr={canManageSmdr}
          burstSending={burstSending}
          onEmitBurst={handleEmitBurst}
        />
      )}

      {subTab === 'import' && dataReady && canManageSmdr && (
        <fieldset disabled={busy} aria-busy={busy} className="glass-panel min-w-0 rounded-[18px] p-5 space-y-4 ui-view-enter">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">Import Historical SMDR Capture</h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Choose the destination PBX and year before uploading a file (up to 5 MiB) or pasting lines. Keep leading spaces intact.
              </p>
            </div>
            <div className="flex max-w-full min-w-0 flex-wrap items-center gap-2 text-xs">
              <select
                aria-label="Import destination PBX"
                disabled={!controllers.length}
                value={importPbxId}
                onChange={(e) => setImportPbxId(e.target.value)}
                className="glass-input max-w-full min-w-0 px-2.5 py-1.5 rounded-[11px]"
              >
                <option value="">{controllers.length ? 'Select a PBX controller' : 'No controllers at this site'}</option>
                {controllers.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name} · {c.site_name} (Area {c.home_area_code}) · {c.parser_profile}
                  </option>
                ))}
              </select>
              <label className={`glass-btn-secondary relative inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] focus-within:ring-2 focus-within:ring-[var(--dashboard-accent)] font-medium whitespace-nowrap ${canImport ? 'cursor-pointer' : 'opacity-50'}`}>
                <Upload aria-hidden="true" className="w-3.5 h-3.5" />
                <span>Upload File</span>
                <input
                  type="file"
                  accept=".txt,.log,.smdr"
                  disabled={!canImport}
                  className="sr-only"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void submitImport(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          </div>

          <div className="glass-subsurface border rounded-[14px] p-3.5 flex flex-wrap items-end gap-3 text-xs">
            <div className="min-w-0 max-w-full">
              <label htmlFor="import-mode" className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                Year for MM/DD records
              </label>
              <select
                id="import-mode"
                aria-describedby={importScopeMode === 'auto' ? 'import-mode-help' : undefined}
                value={importScopeMode}
                onChange={(e) => setImportScopeMode(e.target.value as 'auto' | 'year' | 'range')}
                className="glass-input max-w-full min-w-0 px-2.5 py-1.5 rounded-[11px]"
              >
                <option value="auto">Current year</option>
                <option value="year">Specific year</option>
                <option value="range">Date range (e.g. Dec–Jan)</option>
              </select>
            </div>
            {importScopeMode === 'auto' && (
              <p id="import-mode-help" className="self-center text-slate-600 dark:text-slate-400">
                Future dates and ambiguous December or January dates are held for review.
              </p>
            )}
            {importScopeMode === 'year' && (
              <div>
                <label htmlFor="import-year" className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                  Import Year
                </label>
                <input
                  type="number"
                  min={2000}
                  max={2100}
                  id="import-year"
                  aria-label="Historical import year"
                  value={importYear}
                  onChange={(e) => setImportYear(e.target.value)}
                  className="glass-input w-24 px-2.5 py-1.5 rounded-[11px] font-mono tabular-nums"
                />
              </div>
            )}
            {importScopeMode === 'range' && (
              <>
                <div>
                  <label htmlFor="import-start" className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                    Start Date
                  </label>
                  <input
                    type="date"
                    id="import-start"
                    aria-label="Historical start date"
                    max={importEndDate || undefined}
                    value={importStartDate}
                    onChange={(e) => setImportStartDate(e.target.value)}
                    className="glass-input max-w-full min-w-0 px-2.5 py-1.5 rounded-[11px] font-mono"
                  />
                </div>
                <div>
                  <label htmlFor="import-end" className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                    End Date
                  </label>
                  <input
                    type="date"
                    id="import-end"
                    aria-label="Historical end date"
                    min={importStartDate || undefined}
                    value={importEndDate}
                    onChange={(e) => setImportEndDate(e.target.value)}
                    className="glass-input max-w-full min-w-0 px-2.5 py-1.5 rounded-[11px] font-mono"
                  />
                </div>
              </>
            )}
          </div>

          <form onSubmit={e => { e.preventDefault(); void submitImport(); }} className="space-y-3">
            <textarea
              aria-label="Fixed-width SMDR records"
              rows={5}
              value={pasteContent}
              onChange={(e) => setPasteContent(e.target.value)}
              placeholder="Paste fixed-width MiVoice Business SMDR records here..."
              className="glass-input w-full px-3 py-2 text-xs font-mono rounded-[11px]"
            />
            <button
              type="submit"
              disabled={!canImport || !pasteContent.trim()}
              className="glass-btn-primary px-4 py-2 text-xs font-semibold rounded-[11px] disabled:opacity-50"
            >
              {busy ? 'Processing…' : 'Parse & Import Lines'}
            </button>
            {pasteContent && (
              <button type="button" onClick={() => confirmLeave(() => setPasteContent(''))}
                className="glass-btn-secondary ml-2 px-3 py-2 text-xs rounded-[11px]">
                Clear paste
              </button>
            )}
          </form>
        </fieldset>
      )}

      {subTab === 'map' && dataReady && activeSpec && (
        <div className="glass-panel rounded-[18px] overflow-hidden ui-view-enter">
          <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">{activeSpec.name} — Byte Offset Map</h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{activeSpec.configRequirements}</p>
            </div>
            <select
              value={selectedProfile}
              onChange={(e) => setSelectedProfile(e.target.value)}
              className="glass-input max-w-full min-w-0 px-2.5 py-1.5 text-xs rounded-[11px]"
              aria-label="Parser profile map selector"
            >
              {profiles.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div tabIndex={0} role="region" aria-label="Parser profile field map table" className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">Field</th>
                  <th className="text-left px-4 py-2 font-medium">Identifier</th>
                  <th className="text-right px-4 py-2 font-medium">Start (0-based)</th>
                  <th className="text-right px-4 py-2 font-medium">End (exclusive)</th>
                  <th className="text-right px-4 py-2 font-medium">Width</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--glass-line)]">
                {activeSpec.fields.map((f) => (
                  <tr key={f.name} className="hover:bg-[var(--glass-hover)]">
                    <td className="px-4 py-2 font-medium">{f.label}</td>
                    <td className="px-4 py-2 font-mono text-slate-600 dark:text-slate-400">{f.name}</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">{f.start}</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">{f.end}</td>
                    <td className="px-4 py-2 text-right font-mono tabular-nums">{f.end - f.start}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
      </div>
      <Modal open={decision !== null} onClose={() => setDecision(null)}
        ariaLabelledBy="overlap-decision-title" panelClassName="p-5 space-y-4 text-sm [overflow-wrap:anywhere]">
        {decision && (
          <>
            <h2 id="overlap-decision-title" className="font-semibold">
              {decision.post ? 'Post a repeat call?' : 'Dismiss this duplicate?'}
            </h2>
            <p className="[overflow-wrap:anywhere]">{decision.item.pbx_name} · Capture #{decision.item.raw_record_id}</p>
            <p className="text-xs">{decision.item.error_message}</p>
            {decision.post ? (
              <p>This may add another charge. The saved date and parser profile apply, regardless of the retry controls.</p>
            ) : (
              <p>This closes the review without posting another call.</p>
            )}
            <p className="text-xs font-mono">
              {decision.item.import_year ?? (decision.item.import_start_date
                ? `${decision.item.import_start_date} – ${decision.item.import_end_date}` : 'Original receipt date')}
              {' · '}{decision.item.detected_profile || 'Auto-detect'}
            </p>
            <div className="flex flex-wrap justify-end gap-2">
              <button type="button" autoFocus className="glass-btn-secondary rounded-[11px] px-3 py-2"
                onClick={() => setDecision(null)}>Cancel</button>
              <button type="button" className="glass-btn-primary rounded-[11px] px-3 py-2"
                disabled={busy || !dataReady}
                onClick={() => {
                  setDecision(null);
                  if (decision.post) void handleReprocess([decision.item.id], true);
                  else void handleDismissOverlap(decision.item.id);
                }}>
                {decision.post ? 'Post repeat call' : 'Confirm dismissal'}
              </button>
            </div>
          </>
        )}
      </Modal>
      <Modal open={deleteTarget !== null} onClose={() => setDeleteTarget(null)}
        ariaLabelledBy="quarantine-delete-title" panelClassName="p-5 space-y-4 text-sm [overflow-wrap:anywhere]">
        {deleteTarget && (() => {
          const isSingle = deleteTarget.length === 1;
          const single = deleteTarget[0];
          const openCount = deleteTarget.filter((item) => !item.resolved).length;
          return (
            <>
              <h2 id="quarantine-delete-title" className="font-semibold">
                {isSingle ? 'Delete quarantined SMDR record?' : `Delete ${deleteTarget.length} quarantined SMDR records?`}
              </h2>
              {isSingle ? (
                <>
                  <p className="[overflow-wrap:anywhere]">
                    {single.pbx_name} · {single.error_code} · Capture #{single.raw_record_id} ({single.record_length} chars)
                    {single.resolved ? ' · Resolved' : ' · Open'}
                  </p>
                  <p className="text-xs text-slate-600 dark:text-slate-400">{single.error_message}</p>
                </>
              ) : (
                <p className="text-xs text-slate-600 dark:text-slate-400">
                  Removes all {deleteTarget.length} quarantined records on this page ({openCount} open, {deleteTarget.length - openCount} resolved).
                </p>
              )}
              <p className="text-xs">
                This action cannot be undone. MiCAS removes unlinked captures without replaying them. Posted calls, captures linked to calls or other errors, and unselected quarantine entries are preserved.
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" autoFocus className="glass-btn-secondary rounded-[11px] px-3 py-2"
                  onClick={() => setDeleteTarget(null)}>Cancel</button>
                <button type="button"
                  className="rounded-[11px] bg-red-700 hover:bg-red-800 px-3 py-2 text-white font-semibold disabled:opacity-60"
                  disabled={busy || !dataReady}
                  onClick={() => {
                    const targets = deleteTarget;
                    setDeleteTarget(null);
                    void handleDeleteQuarantine(targets);
                  }}>
                  {isSingle ? 'Delete record' : `Delete ${deleteTarget.length} records`}
                </button>
              </div>
            </>
          );
        })()}
      </Modal>
    </div>
  );
}

