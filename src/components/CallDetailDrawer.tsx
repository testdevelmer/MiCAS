import { isTrunkToTrunk, callCategory, callingParty, calledParty } from '../lib/call-category.ts';
import { Copy, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch, formatDuration, formatPhp, formatTimestamp } from '../lib/api.ts';
import { formatServerTime } from '../lib/date.ts';
import type { CallRecordRow } from '../types/smdr.ts';
import { Drawer } from './ui/Drawer.tsx';
import { getTabId, getTabPanelId, Tabs } from './ui/Tabs.tsx';

interface CallDetailDrawerProps {
  callId: number | null;
  initialTab?: 'overview' | 'timeline' | 'accounting' | 'raw' | 'fields';
  onClose: () => void;
}

interface CallLegItem {
  id: number;
  raw_record_id: number;
  parser_profile: string;
  started_at: string;
  duration_sec: number;
  calling_party: string;
  called_party: string;
  dialed_digits: string | null;
  trunk_number: string | null;
  trunk_type: string | null;
  outcome: string;
  answering_extension: string | null;
  transfer_flag: string | null;
  third_party: string | null;
  call_identifier: string | null;
  call_sequence_id: string | null;
  associated_call_id: string | null;
  raw_text: string | null;
  record_length: number | null;
  source_type: string | null;
  received_at?: string;
  parsed_fields_json: string;
  diagnostics_json: string;
}

interface ComputedChargeTrace {
  status?: string;
  breakdownUnavailable?: boolean;
  reconstructed?: boolean;
  matchedRateName?: string | null;
  matchedPattern?: string | null;
  matchedCallType?: string | null;
  initialIntervalSec?: number;
  subsequentIntervalSec?: number;
  roundingMode?: 'ceil' | 'proportional';
  subscriberMarkupPct?: number;
  minimumChargeCentavos?: number;
  fixedFeeCentavos?: number;
  markupAmountCentavos?: number;
  durationSec?: number;
  initialChargeCentavos?: number;
  subsequentUnits?: string | number;
  subsequentChargeCentavos?: number;
  connectionFeeCentavos?: number;
  baseSubtotalCentavos?: number;
  subscriberChargeCentavos?: number;
  taxPercent?: number;
  taxCentavos?: number;
  totalSubscriberWithTaxCentavos?: number;
  reason?: string;
  traceSteps?: Array<[string, string]>;
}

interface ChargeItem {
  id: number;
  tariff_plan_name: string | null;
  rate_version_name: string | null;
  rate_version_effective_from?: string | null;
  rate_version_notes?: string | null;
  rule_pattern?: string | null;
  rule_call_type?: string | null;
  rule_time_band?: string | null;
  rule_rounding_mode?: string | null;
  rule_initial_interval_sec?: number | null;
  rule_subsequent_interval_sec?: number | null;
  rule_subscriber_markup_pct?: number | null;
  base_cost_centavos: number;
  subscriber_charge_centavos: number;
  tax_centavos: number;
  trace_json: string;
  computed_trace?: ComputedChargeTrace;
  rated_at: string;
}

interface ParsedFieldItem {
  name: string;
  label: string;
  start: number;
  end: number;
  rawSlice: string;
  value: string;
}

interface CallDetail {
  call: CallRecordRow;
  legs: CallLegItem[];
  charges: ChargeItem[];
  timeline: { origin: string | null; chargeLegId: number | null; gaps: string[] };
}

function buildRuler(length: number): string {
  const len = Math.max(length, 80);
  let hundreds = '';
  let tens = '';
  let ones = '';
  for (let i = 0; i < len; i++) {
    hundreds += i >= 100 && i % 10 === 0 ? String(Math.floor(i / 100) % 10) : ' ';
    if (i % 10 === 0) {
      tens += String(Math.floor(i / 10) % 10);
    } else if (i % 5 === 0) {
      tens += '+';
    } else {
      tens += ' ';
    }
    ones += String(i % 10);
  }
  return len >= 100 ? `${hundreds}\n${tens}\n${ones}` : `${tens}\n${ones}`;
}

function readArray(raw?: string): unknown[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isParsedField(value: unknown): value is ParsedFieldItem {
  if (!value || typeof value !== 'object') return false;
  const field = value as Partial<ParsedFieldItem>;
  return typeof field.name === 'string' && typeof field.label === 'string' &&
    typeof field.rawSlice === 'string' && typeof field.value === 'string' &&
    Number.isSafeInteger(field.start) && Number.isSafeInteger(field.end) &&
    Number(field.start) >= 0 && Number(field.end) > Number(field.start);
}

export function CallDetailDrawer({ callId, initialTab, onClose }: CallDetailDrawerProps) {
  const [tab, setTab] = useState<'overview' | 'timeline' | 'accounting' | 'raw' | 'fields' | 'diagnostics' | 'lifecycle'>(initialTab || 'overview');
  const [data, setData] = useState<CallDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [highlightField, setHighlightField] = useState<string | null>(null);
  const [legIndex, setLegIndex] = useState(0);
  const [retry, setRetry] = useState(0);
  const [copyNotice, setCopyNotice] = useState('');
  const markRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const copyRequest = useRef(0);
  const lastTargetRef = useRef<{ callId: number | null; initialTab?: CallDetailDrawerProps['initialTab'] }>({
    callId: null,
    initialTab: undefined,
  });

  useEffect(() => {
    contentRef.current?.scrollTo({ top: 0 });
    copyRequest.current++;
    setCopyNotice('');
  }, [callId, tab, legIndex]);

  useEffect(() => {
    if (tab !== 'raw' || !highlightField) return;
    const mark = markRef.current;
    if (!mark) return;
    const scrollToMark = () => {
      mark.scrollIntoView({ block: 'nearest', inline: 'center' });
    };
    scrollToMark();
    const rafId = window.requestAnimationFrame(scrollToMark);
    const scroller = mark.closest('.raw-smdr-block');
    let lastWidth = scroller?.clientWidth ?? 0;
    const observer =
      typeof ResizeObserver !== 'undefined' && scroller
        ? new ResizeObserver(() => {
            if (scroller.clientWidth !== lastWidth) {
              lastWidth = scroller.clientWidth;
              scrollToMark();
            }
          })
        : null;
    if (observer && scroller) {
      observer.observe(scroller);
    }
    return () => {
      window.cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [tab, legIndex, highlightField]);

  useEffect(() => {
    setNotFound(false);
    if (!callId) {
      lastTargetRef.current = { callId: null, initialTab };
      setData(null);
      setErrorMsg('');
      return;
    }
    const targetChanged =
      lastTargetRef.current.callId !== callId || lastTargetRef.current.initialTab !== initialTab;
    lastTargetRef.current = { callId, initialTab };
    const controller = new AbortController();
    setData(null);
    setLoading(true);
    setErrorMsg('');
    if (targetChanged) {
      setHighlightField(null);
      setLegIndex(0);
      setTab(initialTab || 'overview');
    }
    apiFetch<CallDetail>(`/api/v1/calls/${callId}`, { signal: controller.signal })
      .then(res => { if (!controller.signal.aborted) setData(res); })
      .catch(err => {
        if (!controller.signal.aborted) {
          setNotFound(err instanceof ApiError && err.status === 404);
          setErrorMsg(err instanceof Error ? err.message : 'Failed to load call record details.');
        }
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [callId, initialTab, retry]);

  if (!callId) return null;

  const selectedLeg = data?.legs[legIndex];
  const fields = readArray(selectedLeg?.parsed_fields_json);
  const parsedFields = fields?.filter(isParsedField) ?? [];
  const warnings = readArray(selectedLeg?.diagnostics_json);
  const diagnostics = warnings?.filter((item): item is string => typeof item === 'string') ?? [];
  const providerRoute = data && isTrunkToTrunk(data.call);
  const latestCharge = data?.charges[0];
  const trace = latestCharge?.computed_trace;
  const activeHighlight = parsedFields.find(f => f.name === highlightField) ?? null;
  const inspectLeg = ['raw', 'fields', 'diagnostics', 'lifecycle'].includes(tab);

  function selectLeg(index: number) {
    setLegIndex(index);
    setHighlightField(null);
  }

  async function handleCopyRaw(leg: CallLegItem) {
    if (leg.raw_text === null) return;
    const request = ++copyRequest.current;
    try {
      await navigator.clipboard.writeText(leg.raw_text);
      if (copyRequest.current === request) setCopyNotice('Record copied.');
    } catch {
      if (copyRequest.current === request) setCopyNotice('Clipboard unavailable. Select the record text to copy it.');
    }
  }

  function renderRawHighlighted(rawText: string, range: ParsedFieldItem | null) {
    if (!range || range.start < 0 || range.end <= range.start || range.start >= rawText.length) {
      return rawText;
    }
    const before = rawText.slice(0, range.start);
    const hit = rawText.slice(range.start, range.end);
    const after = rawText.slice(range.end);
    return (
      <>
        <span>{before}</span>
        <mark ref={markRef} className="raw-smdr-mark">{hit}</mark>
        <span>{after}</span>
      </>
    );
  }

  return (
    <Drawer
      open={Boolean(callId)}
      onClose={onClose}
      side="right"
      size="3xl"
      ariaLabelledBy="call-detail-drawer-title"
      panelClassName="glass-drawer"
    >
      <div className="px-4 sm:px-6 py-4 gap-3 border-b border-slate-200/60 dark:border-white/10 flex items-center justify-between">
        <div>
          <h2 id="call-detail-drawer-title" className="text-base font-semibold text-strong">
            Call Record #{callId}
          </h2>
          {data && (
            <p className="text-xs text-muted mt-0.5 tabular-nums">
              {callCategory(data.call)} · {formatTimestamp(data.call.started_at)} · {data.call.pbx_name}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="glass-btn-secondary p-2 shrink-0"
          aria-label="Close detail"
        >
          <X className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {!notFound && <div className="px-4 sm:px-6 py-2.5 border-b border-slate-200/60 dark:border-white/10 overflow-x-auto shrink-0">
        <Tabs
          idPrefix="call-detail"
          ariaLabel="Call record details"
          value={tab}
          onChange={setTab}
          items={[
            { id: 'overview', label: 'Overview' },
            { id: 'timeline', label: `Timeline (${data?.legs.length ?? 0})` },
            { id: 'accounting', label: 'Accounting' },
            { id: 'raw', label: 'Raw SMDR' },
            { id: 'fields', label: 'Parsed Fields' },
            { id: 'diagnostics', label: 'Diagnostics' },
            { id: 'lifecycle', label: 'Lifecycle' },
          ]}
        />
      </div>}

      <div ref={contentRef} className="flex-1 overflow-y-auto p-4 sm:p-6 [overflow-wrap:anywhere]">
        {errorMsg ? (
          <div role="alert" className="glass-subsurface border border-rose-300/60 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 rounded-[14px] px-4 py-3 text-sm">
            {errorMsg}
            <button type="button" className="glass-btn-secondary ml-2 px-3 py-1" onClick={notFound ? onClose : () => setRetry(v => v + 1)}>
              {notFound ? 'Close' : 'Retry loading'}
            </button>
          </div>
        ) : loading || !data ? (
          <div role="status" className="text-sm text-muted">Loading correlated call record...</div>
        ) : (
          <div
            key={tab}
            id={getTabPanelId('call-detail', tab)}
            role="tabpanel"
            aria-labelledby={getTabId('call-detail', tab)}
            className="ui-view-enter"
          >
              {inspectLeg && data.legs.length > 1 && (
                <label className="mb-4 flex flex-wrap items-center gap-2 text-xs font-medium">
                  Call leg
                  <select className="glass-input min-w-0 max-w-full flex-1 px-3 py-2" aria-label="Call leg"
                    value={legIndex} onChange={event => selectLeg(Number(event.target.value))}>
                    {data.legs.map((leg, index) => (
                      <option key={leg.id} value={index}>
                        Leg {index + 1} · {leg.calling_party} → {leg.called_party}{leg.id === data.timeline.chargeLegId ? (data.call.billing_status === 'FREE' ? ' · Free' : ' · Rated leg') : ''}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {inspectLeg && !selectedLeg && <p className="text-sm app-muted">No captured legs are available for this call.</p>}
              {tab === 'overview' && (
                <div className="space-y-5">
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-4 glass-subsurface border rounded-[14px] p-4">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Calling Party</div>
                      <div className="text-sm font-mono font-medium mt-0.5">
                        {callingParty(data.call) || '—'}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {data.call.calling_employee_name ||
                          (data.call.direction !== 'INBOUND' && data.call.calling_party !== data.call.trunk_identifier ? data.call.employee_name : null) ||
                          'External / Unassigned'}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{providerRoute ? 'Destination' : 'Called / Trunk'}</div>
                      <div className="text-sm font-mono font-medium mt-0.5">
                        {calledParty(data.call) || '—'}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {providerRoute ? data.call.trunk_group_name : data.call.called_employee_name ||
                          (data.call.direction === 'INBOUND' || (data.call.direction === 'PRIVATE_TRUNK' && data.call.calling_party === data.call.trunk_identifier) ? data.call.employee_name : null) ||
                          data.call.site_name}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{providerRoute ? 'Private → Public' : data.call.direction === 'PRIVATE_TRUNK' ? 'Remote extension' : 'Dialed / Normalized'}</div>
                      <div className="text-sm font-mono font-medium mt-0.5">
                        {providerRoute ? `${data.call.calling_party} → ${data.call.called_party}` : data.call.normalized_number || data.call.dialed_digits || '—'}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{data.call.outcome}</div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Total Duration</div>
                      <div className="text-sm font-mono font-medium tabular-nums mt-0.5">
                        {formatDuration(data.call.total_duration_sec)}
                      </div>
                    </div>
                    <div className="col-span-2">
                      <div className="text-xs text-slate-500 dark:text-slate-400">Total incl. VAT</div>
                      <div className="text-sm font-mono font-semibold tabular-nums text-[var(--dashboard-accent)] mt-0.5">
                        {data.call.billing_status === 'UNRATED' ? 'Unrated' : formatPhp(data.call.subscriber_charge_centavos + data.call.tax_centavos)}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                        Base {formatPhp(data.call.base_cost_centavos)} · Sub {formatPhp(data.call.subscriber_charge_centavos)} · VAT {formatPhp(data.call.tax_centavos)}
                      </div>
                    </div>
                  </div>

                  <div className="glass-subsurface border rounded-[14px] p-4 space-y-2 text-sm">
                    <div className="font-semibold text-slate-900 dark:text-slate-100">Classification & Correlation</div>
                    <p className="text-slate-600 dark:text-slate-300 text-xs">{data.call.classification_reason}</p>
                    <div className="grid grid-cols-2 gap-2 pt-2 text-xs text-slate-500 dark:text-slate-400">
                      <div>Call Identifier: <span className="font-mono text-slate-900 dark:text-slate-200">{data.call.call_identifier || '—'}</span></div>
                      <div>Associated Call ID: <span className="font-mono text-slate-900 dark:text-slate-200">{data.call.associated_call_id || '—'}</span></div>
                      <div>ANI: <span className="font-mono text-slate-900 dark:text-slate-200">{data.call.ani || '—'}</span></div>
                      <div>DNIS: <span className="font-mono text-slate-900 dark:text-slate-200">{data.call.dnis || '—'}</span></div>
                      <div>Account Code: <span className="font-mono text-slate-900 dark:text-slate-200">{data.call.account_code || '—'}</span></div>
                      <div>Legs / Transfer: <span className="font-mono text-slate-900 dark:text-slate-200">{data.call.leg_count} leg(s) · {data.call.has_transfer ? 'Transfer' : 'Direct'}</span></div>
                    </div>
                  </div>
                </div>
              )}

              {tab === 'timeline' && (
                <section className="space-y-3">
                  <div className="text-xs">
                    <p className="font-semibold">Route reported by MiVB</p>
                    <p>First reported origin {data.timeline.origin || 'Unknown'} · Call outcome {data.call.outcome}</p>
                  </div>
                  {data.timeline.gaps.length > 0 && (
                    <ul aria-label="Route gaps" className="glass-notice space-y-1 rounded-xl p-3 text-xs">
                      {data.timeline.gaps.map((gap, idx) => <li key={`${gap}-${idx}`}>{gap}</li>)}
                    </ul>
                  )}
                  <ol className="space-y-3">
                    {data.legs.map((leg, i) => (
                      <li key={leg.id} className="glass-subsurface rounded-[14px] border p-4">
                        <div className="mb-2 flex flex-wrap justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                          <span>Leg {i + 1} · Sequence {leg.call_sequence_id || 'unreported'} · {leg.parser_profile}</span>
                          <span className="font-mono">{formatTimestamp(leg.started_at)} · {formatDuration(leg.duration_sec)}</span>
                        </div>
                        <p className="font-mono text-sm">{leg.calling_party} → {leg.called_party}</p>
                        <dl className="mt-2 grid grid-cols-2 gap-2 text-xs">
                          <div><dt>Answering extension</dt><dd className="font-mono">{leg.answering_extension || '—'}</dd></div>
                          <div><dt>{leg.trunk_type === 'private' || (data.call.direction === 'PRIVATE_TRUNK' &&
                            leg.trunk_number && leg.trunk_number === data.call.trunk_identifier) ? 'Private Trunk'
                            : leg.trunk_type === 'public' || (leg.trunk_number && data.call.direction !== 'INTERNAL')
                              ? 'External trunk' : 'Reported trunk'}</dt>
                            <dd className="font-mono">{leg.trunk_number || '—'}</dd></div>
                          <div><dt>Outcome</dt><dd className="font-mono">{leg.outcome}</dd></div>
                          <div><dt>Transfer / third party</dt><dd className="font-mono">
                            {[leg.transfer_flag, leg.third_party].filter(Boolean).join(' · ') || '—'}
                          </dd></div>
                          <div><dt>Call ID</dt><dd className="font-mono">{leg.call_identifier || '—'}</dd></div>
                          <div><dt>Associated Call ID</dt><dd className="font-mono">{leg.associated_call_id || '—'}</dd></div>
                        </dl>
                        <button type="button" className="glass-btn-secondary mt-3 px-3 py-2 text-xs"
                          onClick={() => { selectLeg(i); setTab('fields'); }}>
                          Inspect leg {i + 1}
                        </button>
                        {leg.id === data.timeline.chargeLegId && (
                          <p className="mt-3 text-xs font-semibold text-[var(--dashboard-accent)]">
                            {data.call.billing_status === 'FREE' ? 'This leg is free of charge.'
                              : <>This leg generated the current charge · {formatPhp(data.call.subscriber_charge_centavos)} internal charge</>}
                          </p>
                        )}
                      </li>
                    ))}
                  </ol>
                </section>
              )}

              {tab === 'accounting' && (
                <div className="space-y-4">
                  {latestCharge ? (
                    <div className="glass-subsurface border rounded-[14px] p-4 space-y-3 text-sm">
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-3 border-b border-slate-200/60 dark:border-white/10 text-xs">
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">Tariff Plan</div>
                          <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                            {data.call.direction === 'PRIVATE_TRUNK' ? 'Private Trunk · Free' : latestCharge.tariff_plan_name || 'Default'}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">Tariff Version</div>
                          <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                            {latestCharge.rate_version_name || '—'}
                            {latestCharge.rate_version_effective_from
                              ? ` (eff. ${latestCharge.rate_version_effective_from})`
                              : ''}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">Matched Rule</div>
                          <div className="font-medium text-slate-900 dark:text-slate-100 mt-0.5">
                            {trace?.matchedRateName || 'None (Unrated / Zero)'}
                            {trace?.matchedCallType ? ` · ${trace.matchedCallType}` : ''}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">Pattern & Rounding</div>
                          <div className="font-mono text-slate-900 dark:text-slate-100 mt-0.5">
                            {trace?.matchedPattern || latestCharge.rule_pattern || '—'}
                            {trace?.roundingMode || latestCharge.rule_rounding_mode
                              ? ` · ${trace?.roundingMode || latestCharge.rule_rounding_mode}`
                              : ''}
                            {latestCharge.rule_time_band ? ` · ${latestCharge.rule_time_band}` : ''}
                          </div>
                        </div>
                      </div>

                      <div className="space-y-2 text-xs">
                        <div className="font-semibold text-slate-800 dark:text-slate-200">Charge Calculation</div>
                        {trace?.reconstructed && <p className="app-muted">Reconstructed from the tariff and checked against the stored amounts.</p>}
                        {trace?.breakdownUnavailable || !trace?.traceSteps?.length ? (
                          <p className="app-muted">No verified breakdown is available. The totals below are from the saved charge.</p>
                        ) : (
                          trace.traceSteps.map(([stepLabel, stepAmt], idx) => {
                            const isTotalRow = idx === (trace.traceSteps?.length ?? 0) - 1;
                            const isSubtotalRow = stepLabel === 'Provider cost';
                            return (
                              <div
                                key={`${stepLabel}-${idx}`}
                                className={`flex justify-between gap-3 tabular-nums ${
                                  isTotalRow
                                    ? 'pt-2 border-t border-slate-200/60 dark:border-white/10 font-semibold text-[var(--dashboard-accent)]'
                                    : isSubtotalRow
                                      ? 'pt-1.5 border-t border-slate-200/50 dark:border-white/10 font-medium text-slate-900 dark:text-slate-100'
                                      : 'text-slate-700 dark:text-slate-300'
                                }`}
                              >
                                <span>{stepLabel}</span>
                                <span className="font-mono text-right min-w-0">{stepAmt}</span>
                              </div>
                            );
                          })
                        )}
                      </div>

                      <div className="border-t border-slate-200/60 dark:border-white/10 pt-3 grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs tabular-nums">
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">Carrier Cost</div>
                          <div className="font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                            {formatPhp(latestCharge.base_cost_centavos)}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">Subscriber Subtotal</div>
                          <div className="font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                            {formatPhp(latestCharge.subscriber_charge_centavos)}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">VAT{trace?.taxPercent != null ? ` (${trace.taxPercent}%)` : ''}</div>
                          <div className="font-mono font-semibold text-slate-900 dark:text-slate-100 mt-0.5">
                            {formatPhp(latestCharge.tax_centavos)}
                          </div>
                        </div>
                        <div>
                          <div className="text-slate-500 dark:text-slate-400">Total incl. VAT</div>
                          <div className="font-mono font-bold text-[var(--dashboard-accent)] mt-0.5">
                            {formatPhp(latestCharge.subscriber_charge_centavos + latestCharge.tax_centavos)}
                          </div>
                        </div>
                      </div>

                      <div className="text-xs text-slate-500 dark:text-slate-400 pt-2 border-t border-slate-200/60 dark:border-white/10 flex flex-wrap items-center justify-between gap-2">
                        <span>{trace?.reason}</span>
                        <span className="font-mono tabular-nums">Rated {formatServerTime(latestCharge.rated_at)}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="text-sm text-slate-500">No charge trace recorded.</div>
                  )}
                </div>
              )}

              {tab === 'raw' && selectedLeg && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs app-muted">
                    <span>Raw record #{selectedLeg.raw_record_id} · {selectedLeg.parser_profile}</span>
                    {selectedLeg.raw_text !== null && (
                      <button type="button" onClick={() => handleCopyRaw(selectedLeg)}
                        className="glass-btn-secondary inline-flex items-center gap-1 px-3 py-2">
                        <Copy className="size-3" aria-hidden="true" /> Copy record
                      </button>
                    )}
                  </div>
                  {copyNotice && <p role="status" className="text-xs">{copyNotice}</p>}
                  {selectedLeg.raw_text === null ? (
                    <p className="text-xs app-muted">Raw capture unavailable. The parsed leg is still available in the timeline.</p>
                  ) : (
                    <>
                      {parsedFields.length > 0 && (
                        <label className="flex flex-col gap-1 text-xs">Highlight field
                          <select className="glass-input w-full min-w-0 px-3 py-2" value={highlightField ?? ''}
                            onChange={event => setHighlightField(event.target.value || null)}>
                            <option value="">No highlight</option>
                            {parsedFields.map(f => <option key={f.name} value={f.name}>{f.label} ({f.start}:{f.end})</option>)}
                          </select>
                        </label>
                      )}
                      <div tabIndex={0} role="region" aria-label="Raw SMDR record" className="raw-smdr-block text-slate-900 dark:text-slate-100">
                        <span className="mb-1.5 block select-none border-b border-slate-300/40 pb-1 text-slate-400 dark:border-white/10 dark:text-slate-500">
                          {buildRuler(selectedLeg.raw_text.length)}
                        </span>
                        <div>{renderRawHighlighted(selectedLeg.raw_text, activeHighlight)}</div>
                      </div>
                      {activeHighlight && <p className="text-xs">{activeHighlight.label} · <span className="font-mono">{activeHighlight.value || 'Blank'}</span></p>}
                    </>
                  )}
                </div>
              )}

              {tab === 'fields' && selectedLeg && (
                <div className="@container space-y-3 text-xs">
                  <p className="app-muted">{selectedLeg.parser_profile} · {parsedFields.length} fields
                    {selectedLeg.raw_text === null ? ' · Raw capture unavailable' : ' · Select a field to locate it in the raw record.'}</p>
                  {(!fields || parsedFields.length !== fields.length) && <p role="status">Some saved fields could not be read.</p>}
                  {parsedFields.length > 0 && (
                    <div className="glass-subsurface rounded-[14px] border divide-y divide-[var(--glass-line)]">
                      {parsedFields.map(f => (
                        <div key={f.name} className="grid grid-cols-1 @min-[480px]:grid-cols-[1fr_1fr_1fr] gap-2 items-center px-3 py-2">
                          <div>
                            {selectedLeg.raw_text === null ? <strong>{f.label}</strong> :
                              <button type="button" className="font-medium text-left underline underline-offset-2 py-1"
                                onClick={() => { setHighlightField(f.name); setTab('raw'); }}>{f.label}</button>}
                            <span className="ml-2 app-muted font-mono">{f.start}:{f.end}</span>
                          </div>
                          <div className="min-w-0"><span className="app-muted">Raw </span>
                            <span className="font-mono whitespace-pre-wrap">[{f.rawSlice}]</span>
                          </div>
                          <div><span className="app-muted">Parsed </span><span className="font-mono">{f.value || 'Blank'}</span></div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {tab === 'diagnostics' && selectedLeg && (
                <div className="space-y-3 text-xs">
                  <div className="glass-subsurface border rounded-[14px] p-4 space-y-2">
                    <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">Parser Diagnostics</div>
                    {(!warnings || diagnostics.length !== warnings.length) && <p role="status">Some saved diagnostics could not be read.</p>}
                    {warnings && warnings.length === 0 ? (
                      <p className="text-slate-500 dark:text-slate-400">No warnings reported during fixed-width parsing.</p>
                    ) : diagnostics.length > 0 ? (
                      <ul className="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
                        {diagnostics.map((d, idx) => (
                          <li key={idx}>{d}</li>
                        ))}
                      </ul>
                    ) : null}
                  </div>
                </div>
              )}

              {tab === 'lifecycle' && selectedLeg && (
                <div className="glass-subsurface border rounded-[14px] p-5">
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
                    Processing & Rating Audit Trail
                  </div>
                  <ol className="smdr-tl text-xs">
                    <li>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">1. Record received</div>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                        Source: {selectedLeg.source_type || 'Unavailable'} · {selectedLeg.received_at ? formatServerTime(selectedLeg.received_at) : 'Receipt time unavailable'} · Raw #{selectedLeg.raw_record_id ?? '—'}
                      </div>
                    </li>
                    <li>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">2. Fixed-Width Profile Parsed</div>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                        Profile: <span className="font-mono">{selectedLeg.parser_profile || 'Unavailable'}</span> · {parsedFields.length} fields extracted · {data.call.leg_count} leg(s) correlated
                      </div>
                    </li>
                    <li>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">3. Correlated call classification</div>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                        {callCategory(data.call)} · {data.call.classification_reason}
                      </div>
                    </li>
                    <li>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">4. Correlated call rating</div>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                        Status: {data.call.billing_status} · Base {formatPhp(data.call.base_cost_centavos)} · Charge {formatPhp(data.call.subscriber_charge_centavos)} · Rated {latestCharge ? formatServerTime(latestCharge.rated_at) : '—'}
                      </div>
                    </li>
                  </ol>
                </div>
              )}
            </div>
        )}
      </div>
    </Drawer>
  );
}
