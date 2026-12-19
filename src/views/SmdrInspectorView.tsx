import { Check, Copy, RefreshCw, Upload } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { SmdrLiveVerification } from '../components/SmdrLiveVerification.tsx';
import { apiFetch, formatTimestamp } from '../lib/api.ts';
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
  id: number;
  raw_record_id: number;
  pbx_id: number;
  pbx_name: string;
  configured_profile: string;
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
  id: number;
  name: string;
  home_area_code: string;
  parser_profile: string;
}

function buildByteRuler(length: number) {
  let hundreds = '';
  let tens = '';
  let ones = '';
  const total = Math.max(length, 60);
  for (let i = 0; i < total; i++) {
    hundreds += i >= 100 && i % 10 === 0 ? String(Math.floor(i / 100) % 10) : ' ';
    tens += i % 10 === 0 ? String(Math.floor(i / 10) % 10) : ' ';
    ones += String(i % 10);
  }
  return { hundreds: total >= 100 ? hundreds : '', tens, ones };
}

export function SmdrInspectorView({
  userRole,
  onAlertsChanged,
  initialQuarantineSite,
}: {
  userRole?: UserRole;
  onAlertsChanged?: () => void;
  initialQuarantineSite?: { id?: number; name?: string } | null;
}) {
  const canManageSmdr = !userRole || userRole === 'Super Administrator' || userRole === 'System Administrator';
  const [subTab, setSubTab] = useState<'raw' | 'quarantine' | 'stream' | 'import' | 'map'>(initialQuarantineSite ? 'quarantine' : 'stream');
  const [quarantineSiteId, setQuarantineSiteId] = useState(initialQuarantineSite?.id);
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
  const [copiedRaw, setCopiedRaw] = useState(false);
  const [pasteContent, setPasteContent] = useState('');
  const [importPbxId, setImportPbxId] = useState('1');
  const [importScopeMode, setImportScopeMode] = useState<'auto' | 'year' | 'range'>('auto');
  const [importYear, setImportYear] = useState(String(new Date().getUTCFullYear()));
  const [importStartDate, setImportStartDate] = useState('');
  const [importEndDate, setImportEndDate] = useState('');
  const [reprocessScopeMode, setReprocessScopeMode] = useState<'persisted' | 'year' | 'range'>('persisted');
  const [reprocessYear, setReprocessYear] = useState(String(new Date().getUTCFullYear()));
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

  async function loadData(page = pagination.page) {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setErrorMsg('');
    const query = new URLSearchParams({ page: String(page) });
    if (quarantineSiteId) query.set('siteId', String(quarantineSiteId));
    try {
      const [errRes, profRes, pbxRes] = await Promise.all([
        apiFetch<{ errors: QuarantineError[]; rawRecords: RawRecord[]; pagination: QuarantinePage }>(`/api/v1/smdr/errors?${query}`),
        apiFetch<{ profiles: ProfileSpec[] }>('/api/v1/smdr/profiles'),
        apiFetch<{ controllers: ControllerOption[] }>('/api/v1/pbx'),
      ]);
      if (sequence !== loadSequence.current) return;
      setErrors(errRes.errors);
      setPagination(errRes.pagination);
      setRawRecords(errRes.rawRecords);
      setProfiles(profRes.profiles);
      setControllers(pbxRes.controllers);
      setSelectedRawId((prev) =>
        prev && errRes.rawRecords.some((r) => r.id === prev) ? prev : errRes.rawRecords[0]?.id ?? null
      );
      if (pbxRes.controllers.length > 0 && !pbxRes.controllers.some((c) => String(c.id) === importPbxId)) {
        setImportPbxId(String(pbxRes.controllers[0].id));
      }
    } catch (err) {
      if (sequence === loadSequence.current) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to load SMDR inspector records');
      }
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  }

  useEffect(() => {
    if (subTab !== 'stream') void loadData(1);
    return () => { loadSequence.current++; };
  }, [subTab, quarantineSiteId]);

  async function handleEmitBurst() {
    setBurstSending(true);
    setNotice('');
    setErrorMsg('');
    try {
      const res = await apiFetch<{ sentCount: number; activeSockets: number }>('/api/v1/simulator/burst', {
        method: 'POST',
        body: JSON.stringify({ fragmented: false }),
      });
      setNotice(
        res.activeSockets > 0
          ? `Sent ${res.sentCount} sample SMDR records over live TCP stream.`
          : `No active TCP collector sockets connected to simulator port.`
      );
      setTimeout(() => {
        setStreamRefreshKey((key) => key + 1);
        onAlertsChanged?.();
      }, 250);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to emit sample SMDR burst');
    } finally {
      setBurstSending(false);
    }
  }

  function buildImportScope(): { ok: true; payload: { importYear?: number; startDate?: string; endDate?: string } } | { ok: false; error: string } {
    if (importScopeMode === 'year') {
      const y = Number(importYear);
      if (!Number.isInteger(y) || y < 2000 || y > 2100) {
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

  async function handleImportPaste(e: FormEvent) {
    e.preventDefault();
    setNotice('');
    setErrorMsg('');
    const scope = buildImportScope();
    if (!scope.ok) {
      setErrorMsg(scope.error);
      return;
    }
    try {
      const res = await apiFetch<{ imported: number; quarantined: number; skippedDuplicateFile: boolean }>(
        '/api/v1/smdr/import',
        {
          method: 'POST',
          body: JSON.stringify({
            pbxId: Number(importPbxId),
            content: pasteContent,
            ...scope.payload,
          }),
        }
      );
      setNotice(
        res.skippedDuplicateFile
          ? 'Duplicate import skipped. These records and dates were already processed.'
          : `Import complete: ${res.imported} parsed, ${res.quarantined} quarantined.`
      );
      setPasteContent('');
      loadData();
      onAlertsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'SMDR import failed');
    }
  }

  async function handleFileUpload(file: File) {
    setNotice('');
    setErrorMsg('');
    const scope = buildImportScope();
    if (!scope.ok) {
      setErrorMsg(scope.error);
      return;
    }
    try {
      const fd = new FormData();
      fd.append('pbxId', importPbxId);
      if (scope.payload.importYear !== undefined) fd.append('importYear', String(scope.payload.importYear));
      if (scope.payload.startDate && scope.payload.endDate) {
        fd.append('startDate', scope.payload.startDate);
        fd.append('endDate', scope.payload.endDate);
      }
      fd.append('file', file);
      const res = await apiFetch<{ imported: number; quarantined: number; skippedDuplicateFile: boolean }>(
        '/api/v1/smdr/import',
        { method: 'POST', body: fd }
      );
      setNotice(
        res.skippedDuplicateFile
          ? `Duplicate file skipped. MiCAS already processed the records and dates in ${file.name}.`
          : `Uploaded ${file.name}: ${res.imported} parsed, ${res.quarantined} quarantined.`
      );
      loadData();
      onAlertsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'File upload failed');
    }
  }

  async function handleReprocess(errId: number, acceptOverlapDuplicate = false) {
    setNotice('');
    setErrorMsg('');
    const scope = buildReprocessScope();
    if (!scope.ok) {
      setErrorMsg(scope.error);
      return;
    }
    try {
      const res = await apiFetch<{ resolved: number; stillFailing: number }>('/api/v1/smdr/reprocess', {
        method: 'POST',
        body: JSON.stringify({
          errorIds: [errId],
          overrideProfileCode: reprocessProfile,
          acceptOverlapDuplicate,
          ...scope.payload,
        }),
      });
      setNotice(
        acceptOverlapDuplicate
          ? `Accepted repeat call review: ${res.resolved} posted, ${res.stillFailing} unresolved.`
          : `Reprocessed: ${res.resolved} resolved, ${res.stillFailing} still failing.`
      );
      loadData();
      onAlertsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Reprocessing failed');
    }
  }

  async function handleDismissOverlap(errId: number) {
    setNotice('');
    setErrorMsg('');
    try {
      const res = await apiFetch<{ dismissed: number; skipped: number }>('/api/v1/smdr/quarantine/dismiss', {
        method: 'POST',
        body: JSON.stringify({ errorIds: [errId] }),
      });
      setNotice(`Dismissed ${res.dismissed} overlapping export duplicate without posting.`);
      loadData();
      onAlertsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Dismiss failed');
    }
  }

  async function handleRunDiscrepancyAudit() {
    setDiscrepancyLoading(true);
    setErrorMsg('');
    try {
      const report = await apiFetch<NonNullable<typeof discrepancyReport>>('/api/v1/smdr/discrepancies');
      setDiscrepancyReport(report);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to run read-only discrepancy audit');
    } finally {
      setDiscrepancyLoading(false);
    }
  }

  // Interrupted captures and incomplete files require individual review.
  const openIds = errors.filter((e) =>
    !e.resolved &&
    !['OVERLAP_DUPLICATE_REVIEW', 'INCOMPLETE_IMPORT_BATCH', 'INTERRUPTED_TCP_RECORD', 'AMBIGUOUS_LINE_BREAK'].includes(e.error_code) &&
    (e.error_code !== 'MISSING_IMPORT_METADATA' || reprocessScopeMode !== 'persisted')
  ).map((e) => e.id);

  async function handleReprocessPage() {
    if (openIds.length === 0) return;
    setNotice('');
    setErrorMsg('');
    const scope = buildReprocessScope();
    if (!scope.ok) {
      setErrorMsg(scope.error);
      return;
    }
    try {
      const res = await apiFetch<{ resolved: number; stillFailing: number }>('/api/v1/smdr/reprocess', {
        method: 'POST',
        body: JSON.stringify({
          errorIds: openIds,
          overrideProfileCode: reprocessProfile,
          ...scope.payload,
        }),
      });
      setNotice(`Batch reprocess complete: ${res.resolved} resolved, ${res.stillFailing} still failing.`);
      loadData();
      onAlertsChanged?.();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Batch reprocessing failed');
    }
  }

  async function handleCopyRaw(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedRaw(true);
      setTimeout(() => setCopiedRaw(false), 1800);
    } catch {
      setNotice('Copy to clipboard unavailable.');
    }
  }

  const activeSpec = profiles.find((p) => p.code === selectedProfile) ?? profiles[0] ?? null;
  const selectedRaw = rawRecords.find((r) => r.id === selectedRawId) ?? rawRecords[0] ?? null;
  const selectedRawError = selectedRaw
    ? errors.find((e) => e.raw_record_id === selectedRaw.id && !e.resolved) ?? null
    : null;
  const inspectProfileCode =
    rawInspectProfile || selectedRaw?.detected_profile || selectedProfile;
  const inspectSpec =
    profiles.find((p) => p.code === inspectProfileCode) ?? activeSpec;
  const hoveredSpec = inspectSpec?.fields.find((f) => f.name === hoverField) ?? null;

  if (subTab !== 'stream' && loading && profiles.length === 0) {
    return <div className="text-xs text-slate-600 dark:text-slate-400">Loading SMDR inspector &amp; parser diagnostics...</div>;
  }

  if (subTab !== 'stream' && errorMsg && profiles.length === 0) {
    return (
      <div className="glass-panel rounded-[18px] p-6 text-xs text-red-700 dark:text-red-300 flex items-center justify-between gap-4">
        <span>{errorMsg}</span>
        <button
          type="button"
          onClick={() => void loadData()}
          className="glass-btn-secondary px-3 py-1.5 rounded-[11px] font-medium whitespace-nowrap text-slate-900 dark:text-slate-100"
        >
          Retry
        </button>
      </div>
    );
  }

  const unresolvedCount = pagination.unresolved;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            SMDR Inspector &amp; Parser Diagnostics
          </h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Live collector verification, fixed-width field inspection, and quarantine recovery
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="glass-seg" role="tablist" aria-label="SMDR Inspector sections">
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'stream'}
              onClick={() => setSubTab('stream')}
              className="glass-seg-btn text-slate-700 dark:text-slate-300"
            >
              Live Verification
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'raw'}
              onClick={() => setSubTab('raw')}
              className="glass-seg-btn text-slate-700 dark:text-slate-300"
            >
              Raw vs Parsed
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'quarantine'}
              onClick={() => setSubTab('quarantine')}
              className="glass-seg-btn text-slate-700 dark:text-slate-300"
            >
              Quarantine{unresolvedCount > 0 ? ` (${unresolvedCount})` : ''}
            </button>
            {canManageSmdr && (
              <button
                type="button"
                role="tab"
                aria-selected={subTab === 'import'}
                onClick={() => setSubTab('import')}
                className="glass-seg-btn text-slate-700 dark:text-slate-300"
              >
                Import Capture
              </button>
            )}
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'map'}
              onClick={() => setSubTab('map')}
              className="glass-seg-btn text-slate-700 dark:text-slate-300"
            >
              Field Offset Map
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              if (subTab === 'stream') setStreamRefreshKey((key) => key + 1);
              else void loadData();
            }}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-[11px] whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${subTab !== 'stream' && loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className="glass-notice px-4 py-2.5 text-xs rounded-[14px] text-slate-900 dark:text-slate-100">
          {notice}
        </div>
      )}

      {errorMsg && (
        <div className="px-4 py-2.5 text-xs rounded-[14px] border border-red-400/40 bg-red-500/15 backdrop-blur-sm text-red-900 dark:text-red-200">
          {errorMsg}
        </div>
      )}

      {subTab === 'raw' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 ui-view-enter">
          <div className="lg:col-span-4 glass-panel rounded-[18px] overflow-hidden flex flex-col">
            <div className="px-4 py-3 border-b border-[var(--glass-line)] flex items-center justify-between">
              <h2 className="text-sm font-semibold">Recent Raw Captures</h2>
              <span className="text-xs text-slate-600 dark:text-slate-400 tabular-nums">{rawRecords.length} lines</span>
            </div>
            <div className="max-h-[540px] overflow-y-auto divide-y divide-[var(--glass-line)] text-xs">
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
                        <span className="font-semibold text-slate-900 dark:text-slate-100">
                          #{r.id} · {r.pbx_name}
                        </span>
                        <span>{r.record_length} chars</span>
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

          <div className="lg:col-span-8 glass-panel rounded-[18px] p-5 space-y-4">
            {!selectedRaw ? (
              <div className="py-12 text-center text-xs text-slate-500 dark:text-slate-400">
                Select a raw SMDR capture from the left to inspect its byte-level field breakdown.
              </div>
            ) : (
              <>
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                      Capture #{selectedRaw.id} · {selectedRaw.pbx_name} ({selectedRaw.record_length} chars)
                    </h2>
                    <div className="text-xs text-slate-600 dark:text-slate-400 font-mono mt-0.5">
                      Profile: {selectedRaw.detected_profile || 'unmatched'} · Status: {selectedRaw.parse_status} ·{' '}
                      {formatTimestamp(selectedRaw.received_at)}
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <select
                      aria-label="Inspect raw capture using profile"
                      value={inspectSpec?.code ?? ''}
                      onChange={(e) => {
                        setRawInspectProfile(e.target.value);
                        setHoverField(null);
                      }}
                      className="glass-input px-2.5 py-1.5 text-xs rounded-[11px]"
                    >
                      {profiles.map((p) => (
                        <option key={p.code} value={p.code}>
                          Layout: {p.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => handleCopyRaw(selectedRaw.raw_text)}
                      className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px]"
                    >
                      {copiedRaw ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      <span>{copiedRaw ? 'Copied' : 'Copy Raw Line'}</span>
                    </button>
                  </div>
                </div>

                {selectedRawError && (
                  <div className="glass-subsurface border border-amber-500/30 rounded-[12px] px-3 py-2 text-xs text-amber-800 dark:text-amber-300 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>{selectedRawError.error_code}:</strong> {selectedRawError.error_message}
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

                {(() => {
                  const raw = selectedRaw.raw_text;
                  const ruler = buildByteRuler(raw.length);
                  return (
                    <div className="raw-smdr-block">
                      <div className="text-slate-400 dark:text-slate-500 select-none leading-tight">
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
                  <div className="overflow-x-auto max-h-72">
                    <table className="w-full text-xs">
                      <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b sticky top-0">
                        <tr>
                          <th className="text-left px-3 py-2 font-medium">Field</th>
                          <th className="text-right px-3 py-2 font-medium">Byte Range</th>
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
                              onClick={() => setHoverField(active ? null : f.name)}
                              className={`cursor-pointer ${active ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--glass-hover)]'}`}
                            >
                              <td className="px-3 py-1.5 font-medium">{f.label}</td>
                              <td className="px-3 py-1.5 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                                {f.start}..{f.end}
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

      {subTab === 'quarantine' && (
        <div className="glass-panel rounded-[18px] overflow-hidden ui-view-enter">
          <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-sm font-semibold">Quarantined SMDR Records</h2>
              {quarantineSiteId && (
                <button type="button" className="glass-btn-secondary px-2 py-1 text-xs"
                  onClick={() => setQuarantineSiteId(undefined)}>
                  {initialQuarantineSite?.name ?? `Site #${quarantineSiteId}`} · Show all sites
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <span className="text-slate-600 dark:text-slate-400">
                {canManageSmdr ? 'Reprocess Profile:' : 'Profile Spec:'}
              </span>
              <select
                value={reprocessProfile}
                onChange={(e) => setReprocessProfile(e.target.value)}
                className="glass-input px-2.5 py-1 rounded-[11px]"
              >
                <option value="auto">Auto-Detect (90–207 chars)</option>
                {profiles.map((p) => (
                  <option key={p.code} value={p.code}>
                    {p.name}
                  </option>
                ))}
              </select>
              {canManageSmdr && (
                <>
                  <select
                    aria-label="Reprocess historical year scope"
                    value={reprocessScopeMode}
                    onChange={(e) => setReprocessScopeMode(e.target.value as 'persisted' | 'year' | 'range')}
                    className="glass-input px-2.5 py-1 rounded-[11px]"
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
                    <div className="flex items-center gap-1.5">
                      <input
                        type="date"
                        aria-label="Reprocess start date"
                        value={reprocessStartDate}
                        onChange={(e) => setReprocessStartDate(e.target.value)}
                        className="glass-input px-2 py-1 rounded-[11px] font-mono"
                      />
                      <span className="text-slate-500">to</span>
                      <input
                        type="date"
                        aria-label="Reprocess end date"
                        value={reprocessEndDate}
                        onChange={(e) => setReprocessEndDate(e.target.value)}
                        className="glass-input px-2 py-1 rounded-[11px] font-mono"
                      />
                    </div>
                  )}
                </>
              )}
              {canManageSmdr && (
                <button
                  type="button"
                  onClick={handleRunDiscrepancyAudit}
                  disabled={discrepancyLoading}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[11px] font-medium whitespace-nowrap"
                >
                  <span>{discrepancyLoading ? 'Auditing…' : 'Read-Only Discrepancy Audit'}</span>
                </button>
              )}
              {canManageSmdr && openIds.length > 0 && (
                <button
                  type="button"
                  disabled={loading}
                  onClick={handleReprocessPage}
                  className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-[11px] font-medium whitespace-nowrap"
                >
                  <RefreshCw className="w-3 h-3" />
                  <span>Reprocess Eligible on This Page ({openIds.length})</span>
                </button>
              )}
            </div>
          </div>
          {pagination.pages > 1 && (
            <nav aria-label="Quarantine pages" className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--glass-line)] px-4 py-2 text-xs">
              <span>{pagination.unresolved.toLocaleString()} open · {pagination.total.toLocaleString()} total</span>
              <div className="flex items-center gap-3">
                <button type="button" disabled={loading || pagination.page <= 1}
                  onClick={() => void loadData(pagination.page - 1)}
                  className="glass-btn-secondary rounded-lg px-3 py-1 disabled:opacity-50">Previous</button>
                <span aria-live="polite">Page {pagination.page} of {pagination.pages}</span>
                <button type="button" disabled={loading || pagination.page >= pagination.pages}
                  onClick={() => void loadData(pagination.page + 1)}
                  className="glass-btn-secondary rounded-lg px-3 py-1 disabled:opacity-50">Next</button>
              </div>
            </nav>
          )}
          <div className="divide-y divide-[var(--glass-line)] text-xs">
            {loading ? (
              <div className="p-6 text-center text-slate-500 dark:text-slate-400">Loading quarantined records…</div>
            ) : errors.length === 0 ? (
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
                  <div key={err.id} className="p-4 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="font-semibold">
                        {err.pbx_name} · {err.error_code} · Length {err.record_length} chars
                        {err.import_year ? ` · Import Year ${err.import_year}` : ''}
                        {err.import_start_date && err.import_end_date
                          ? ` · Range ${err.import_start_date}..${err.import_end_date}`
                          : ''}
                      </div>
                      {err.resolved ? (
                        <span className="text-emerald-700 dark:text-emerald-400 font-medium">{resolvedLabel}</span>
                      ) : canManageSmdr ? (
                        isOverlapReview ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => handleReprocess(err.id, true)}
                              className="glass-btn-primary inline-flex items-center gap-1 px-2.5 py-1 rounded-[11px] font-medium"
                            >
                              <Check className="w-3 h-3" />
                              <span>Accept Repeat Call</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDismissOverlap(err.id)}
                              className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-[11px] font-medium"
                            >
                              <span>Dismiss Duplicate</span>
                            </button>
                          </div>
                        ) : err.error_code === 'MISSING_IMPORT_METADATA' && reprocessScopeMode === 'persisted' ? (
                          <span>Select a year or date range to retry</span>
                        ) : err.error_code === 'AMBIGUOUS_LINE_BREAK' ? (
                          <span>Import a corrected copy to retry</span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleReprocess(err.id)}
                            className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-[11px] font-medium"
                          >
                            <RefreshCw className="w-3 h-3" />
                            <span>Reprocess</span>
                          </button>
                        )
                      ) : (
                        <span className="text-amber-700 dark:text-amber-300 font-medium">Open</span>
                      )}
                    </div>
                    <div className="text-slate-600 dark:text-slate-400">{err.error_message}</div>
                    {err.resolution_note && (
                      <div className="text-[11px] text-slate-600 dark:text-slate-400 font-medium">
                        {err.resolution_note}
                      </div>
                    )}
                    <pre className="raw-smdr-block text-amber-700 dark:text-amber-300">{err.raw_text}</pre>
                  </div>
                );
              })
            )}
          </div>
          {discrepancyReport && (
            <div className="border-t border-[var(--glass-line)] p-4 space-y-3 bg-[var(--glass-subsurface)] text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold">
                  Read-Only Billing &amp; Recovery Discrepancy Audit (no records modified)
                </div>
                <button
                  type="button"
                  onClick={() => setDiscrepancyReport(null)}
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
          refreshKey={streamRefreshKey}
          canManageSmdr={canManageSmdr}
          burstSending={burstSending}
          onEmitBurst={handleEmitBurst}
        />
      )}

      {subTab === 'import' && canManageSmdr && (
        <div className="glass-panel rounded-[18px] p-5 space-y-4 ui-view-enter">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold">Import Historical SMDR Capture</h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Upload `.smdr` / `.log` capture files or paste raw fixed-width lines without trimming leading spaces
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={importPbxId}
                onChange={(e) => setImportPbxId(e.target.value)}
                className="glass-input px-2.5 py-1.5 rounded-[11px]"
              >
                {controllers.map((c) => (
                  <option key={c.id} value={String(c.id)}>
                    {c.name} (Area {c.home_area_code})
                  </option>
                ))}
              </select>
              <label className="glass-btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 rounded-[11px] cursor-pointer font-medium whitespace-nowrap">
                <Upload className="w-3.5 h-3.5" />
                <span>Upload File</span>
                <input
                  type="file"
                  accept=".txt,.log,.smdr"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleFileUpload(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </div>
          </div>

          <div className="glass-subsurface border rounded-[14px] p-3.5 flex flex-wrap items-end gap-3 text-xs">
            <div>
              <label className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                Historical Year Context (MM/DD Resolution)
              </label>
              <select
                aria-label="Historical year context mode"
                value={importScopeMode}
                onChange={(e) => setImportScopeMode(e.target.value as 'auto' | 'year' | 'range')}
                className="glass-input px-2.5 py-1.5 rounded-[11px]"
              >
                <option value="auto">Current Year (hold cross-year &amp; future)</option>
                <option value="year">Explicit Calendar Year</option>
                <option value="range">Explicit Date Range (e.g. Dec–Jan)</option>
              </select>
            </div>
            {importScopeMode === 'year' && (
              <div>
                <label className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                  Import Year
                </label>
                <input
                  type="number"
                  min={2000}
                  max={2100}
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
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                    Start Date
                  </label>
                  <input
                    type="date"
                    aria-label="Historical start date"
                    value={importStartDate}
                    onChange={(e) => setImportStartDate(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono"
                  />
                </div>
                <div>
                  <label className="block text-slate-600 dark:text-slate-400 mb-1 font-medium">
                    End Date
                  </label>
                  <input
                    type="date"
                    aria-label="Historical end date"
                    value={importEndDate}
                    onChange={(e) => setImportEndDate(e.target.value)}
                    className="glass-input px-2.5 py-1.5 rounded-[11px] font-mono"
                  />
                </div>
              </>
            )}
          </div>

          <form onSubmit={handleImportPaste} className="space-y-3">
            <textarea
              rows={5}
              value={pasteContent}
              onChange={(e) => setPasteContent(e.target.value)}
              placeholder="Paste fixed-width MiVoice Business SMDR records here..."
              className="glass-input w-full px-3 py-2 text-xs font-mono rounded-[11px]"
            />
            <button
              type="submit"
              disabled={!pasteContent.trim()}
              className="glass-btn-primary px-4 py-2 text-xs font-semibold rounded-[11px] disabled:opacity-50"
            >
              Parse &amp; Import Lines
            </button>
          </form>
        </div>
      )}

      {subTab === 'map' && activeSpec && (
        <div className="glass-panel rounded-[18px] overflow-hidden ui-view-enter">
          <div className="px-4 py-3 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-semibold">{activeSpec.name} — Byte Offset Map</h2>
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">{activeSpec.configRequirements}</p>
            </div>
            <select
              value={selectedProfile}
              onChange={(e) => setSelectedProfile(e.target.value)}
              className="glass-input px-2.5 py-1.5 text-xs rounded-[11px]"
              aria-label="Parser profile map selector"
            >
              {profiles.map((p) => (
                <option key={p.code} value={p.code}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b">
                <tr>
                  <th className="text-left px-4 py-2 font-medium">Field</th>
                  <th className="text-left px-4 py-2 font-medium">Identifier</th>
                  <th className="text-right px-4 py-2 font-medium">Start</th>
                  <th className="text-right px-4 py-2 font-medium">End</th>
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
  );
}

