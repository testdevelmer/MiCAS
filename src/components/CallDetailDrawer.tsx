import { Copy, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiFetch, formatDuration, formatPhp, formatTimestamp } from '../lib/api.ts';
import type { CallRecordRow } from '../types/smdr.ts';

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

export function CallDetailDrawer({ callId, initialTab, onClose }: CallDetailDrawerProps) {
  const [tab, setTab] = useState<'overview' | 'timeline' | 'accounting' | 'raw' | 'fields' | 'diagnostics' | 'lifecycle'>(initialTab || 'overview');
  const [data, setData] = useState<CallDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [highlightField, setHighlightField] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<number | null>(null);

  useEffect(() => {
    if (!callId) {
      setData(null);
      setErrorMsg('');
      return;
    }
    let cancelled = false;
    setData(null);
    setLoading(true);
    setErrorMsg('');
    setHighlightField(null);
    setTab(initialTab || 'overview');
    apiFetch<CallDetail>(`/api/v1/calls/${callId}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setData(null);
          setErrorMsg(err instanceof Error ? err.message : 'Failed to load call record details.');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [callId, initialTab]);

  useEffect(() => {
    if (!callId) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [callId, onClose]);

  if (!callId) return null;

  function safeJsonParse<T>(raw: string | null | undefined, fallback: T): T {
    if (!raw) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  const firstLeg = data?.legs[0];
  const parsedFields = firstLeg
    ? safeJsonParse<ParsedFieldItem[]>(firstLeg.parsed_fields_json, [])
    : [];
  const diagnostics = firstLeg ? safeJsonParse<string[]>(firstLeg.diagnostics_json, []) : [];
  const latestCharge = data?.charges[0];
  const trace: ComputedChargeTrace | null = latestCharge
    ? latestCharge.computed_trace ?? safeJsonParse<ComputedChargeTrace | null>(latestCharge.trace_json, null)
    : null;

  const activeHighlight = parsedFields.find((f) => f.name === highlightField) ?? null;

  async function handleCopyRaw(leg: CallLegItem) {
    if (leg.raw_text === null) return;
    try {
      await navigator.clipboard.writeText(leg.raw_text);
      setCopiedId(leg.id);
      setTimeout(() => setCopiedId(null), 1800);
    } catch {
      // ignore clipboard errors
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
        <mark className="raw-smdr-mark">{hit}</mark>
        <span>{after}</span>
      </>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/35 backdrop-blur-[4px] flex justify-end ui-backdrop-enter"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-3xl glass-drawer h-full flex flex-col ui-drawer-enter">
        <div className="px-6 py-4 border-b border-slate-200/60 dark:border-white/10 flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900 dark:text-slate-100">
              Call Record #{callId}
            </h2>
            {data && (
              <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                {data.call.direction} · {data.call.destination_type} · {formatTimestamp(data.call.started_at)} · {data.call.pbx_name}
              </p>
            )}
          </div>
          <button
            onClick={onClose}
            className="glass-btn-secondary p-2"
            aria-label="Close detail"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="px-6 py-2.5 border-b border-slate-200/60 dark:border-white/10 overflow-x-auto shrink-0">
          <div className="glass-seg">
            {(
              [
                ['overview', 'Overview'],
                ['timeline', `Timeline (${data?.legs.length ?? 0})`],
                ['accounting', 'Accounting'],
                ['raw', 'Raw SMDR'],
                ['fields', 'Parsed Fields'],
                ['diagnostics', 'Diagnostics'],
                ['lifecycle', 'Lifecycle'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className="glass-seg-btn text-slate-700 dark:text-slate-300"
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-6">
          {errorMsg ? (
            <div className="glass-subsurface border border-rose-300/60 dark:border-rose-500/30 text-rose-700 dark:text-rose-300 rounded-[14px] px-4 py-3 text-sm">
              {errorMsg}
            </div>
          ) : loading || !data ? (
            <div className="text-sm text-slate-600 dark:text-slate-400">Loading correlated call record...</div>
          ) : (
            <div key={tab} className="ui-view-enter">
              {tab === 'overview' && (
                <div className="space-y-5">
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-4 glass-subsurface border rounded-[14px] p-4">
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Calling Party</div>
                      <div className="text-sm font-mono font-medium mt-0.5">
                        {data.call.calling_employee_name
                          ? `${data.call.calling_employee_name} - ${data.call.calling_party}`
                          : data.call.calling_party}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {data.call.calling_employee_name ||
                          (data.call.direction !== 'INBOUND' ? data.call.employee_name : null) ||
                          'External / Unassigned'}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Called / Trunk</div>
                      <div className="text-sm font-mono font-medium mt-0.5">
                        {data.call.called_employee_name
                          ? `${data.call.called_employee_name} - ${data.call.called_party}`
                          : data.call.called_party}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">
                        {data.call.called_employee_name || data.call.department_name || data.call.site_name}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Dialed / Normalized</div>
                      <div className="text-sm font-mono font-medium mt-0.5">
                        {data.call.normalized_number || data.call.dialed_digits || '—'}
                      </div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">{data.call.outcome}</div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Total Duration</div>
                      <div className="text-sm font-mono font-medium tabular-nums mt-0.5">
                        {formatDuration(data.call.total_duration_sec)}
                      </div>
                    </div>
                    <div>
                      <div className="text-xs text-slate-500 dark:text-slate-400">Carrier / Subscriber / Incl. VAT</div>
                      <div className="text-sm font-mono font-semibold tabular-nums text-[var(--dashboard-accent)] mt-0.5">
                        {formatPhp(data.call.subscriber_charge_centavos + data.call.tax_centavos)}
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
                      {data.timeline.gaps.map((gap) => <li key={gap}>{gap}</li>)}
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
                          <div><dt>{leg.trunk_type === 'private' ? 'Private trunk'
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
                        {leg.id === data.timeline.chargeLegId && (
                          <p className="mt-3 text-xs font-semibold text-[var(--dashboard-accent)]">
                            This leg generated the current charge · {formatPhp(data.call.subscriber_charge_centavos)} internal charge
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
                            {latestCharge.tariff_plan_name || 'Default'}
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
                        {trace?.traceSteps && trace.traceSteps.length > 0 ? (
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
                                <span className="font-mono shrink-0">{stepAmt}</span>
                              </div>
                            );
                          })
                        ) : (
                          <>
                            {(trace?.connectionFeeCentavos ?? 0) > 0 && (
                              <div className="flex justify-between tabular-nums">
                                <span>Connection Fee</span>
                                <span className="font-mono">{formatPhp(trace?.connectionFeeCentavos ?? 0)}</span>
                              </div>
                            )}
                            <div className="flex justify-between tabular-nums">
                              <span>
                                Initial Interval
                                {trace?.initialIntervalSec ? ` (${trace.initialIntervalSec}s)` : ''}
                              </span>
                              <span className="font-mono">{formatPhp(trace?.initialChargeCentavos ?? 0)}</span>
                            </div>
                            <div className="flex justify-between tabular-nums">
                              <span>
                                Subsequent Units ({trace?.subsequentUnits ?? 0}
                                {trace?.subsequentIntervalSec ? ` × ${trace.subsequentIntervalSec}s` : ''})
                              </span>
                              <span className="font-mono">{formatPhp(trace?.subsequentChargeCentavos ?? 0)}</span>
                            </div>
                          </>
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
                          <div className="text-slate-500 dark:text-slate-400">VAT ({trace?.taxPercent ?? 0}%)</div>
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
                        <span className="font-mono tabular-nums">Rated {formatTimestamp(latestCharge.rated_at)}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="text-sm text-slate-500">No charge trace recorded.</div>
                  )}
                </div>
              )}

              {tab === 'raw' && (
                <div className="space-y-4">
                  {parsedFields.length > 0 && (
                    <div className="glass-subsurface border rounded-[14px] p-3 space-y-2">
                      <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                        Hover or click a field to highlight fixed-width byte offsets:
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {parsedFields.map((f) => {
                          const active = highlightField === f.name;
                          return (
                            <button
                              key={f.name}
                              type="button"
                              onMouseEnter={() => setHighlightField(f.name)}
                              onClick={() => setHighlightField(active ? null : f.name)}
                              className={`px-2 py-1 text-[11px] font-mono rounded-lg border transition-colors whitespace-nowrap ${
                                active
                                  ? 'glass-btn-primary border-transparent'
                                  : 'glass-subsurface text-slate-700 dark:text-slate-300 hover:bg-white/60 dark:hover:bg-white/10'
                              }`}
                            >
                              {f.label} ({f.start}:{f.end})
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {data.legs.map((leg, i) => (
                    <div key={leg.id} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                        <span>
                          Leg {i + 1} · Raw Record #{leg.raw_record_id}
                          {leg.record_length !== null && ` · ${leg.record_length} characters`}
                        </span>
                        {leg.raw_text !== null && (
                          <button type="button" onClick={() => handleCopyRaw(leg)}
                            className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium">
                            <Copy className="w-3 h-3" />
                            <span>{copiedId === leg.id ? 'Copied' : 'Copy Record'}</span>
                          </button>
                        )}
                      </div>
                      {leg.raw_text === null ? (
                        <p className="text-xs text-slate-600 dark:text-slate-400">
                          The raw capture is unavailable. The parsed leg remains in the timeline.
                        </p>
                      ) : (
                        <div className="raw-smdr-block text-slate-900 dark:text-slate-100">
                          <span className="mb-1.5 block select-none border-b border-slate-300/40 pb-1 text-slate-400 dark:border-white/10 dark:text-slate-500">
                            {buildRuler(leg.record_length ?? leg.raw_text.length)}
                          </span>
                          <div>{i === 0 ? renderRawHighlighted(leg.raw_text, activeHighlight) : leg.raw_text}</div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {tab === 'fields' && (
                <div className="glass-subsurface border rounded-[14px] overflow-hidden">
                  <table className="w-full text-xs">
                    <thead className="glass-subsurface border-b text-slate-500 dark:text-slate-400">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium">Field</th>
                        <th className="text-left px-3 py-2 font-medium">Offsets</th>
                        <th className="text-left px-3 py-2 font-medium">Raw Fixed Slice</th>
                        <th className="text-left px-3 py-2 font-medium">Parsed Value</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/60 dark:divide-white/10">
                      {parsedFields.map((f) => (
                        <tr
                          key={f.name}
                          onClick={() => {
                            setHighlightField(f.name);
                            setTab('raw');
                          }}
                          className="cursor-pointer hover:bg-white/45 dark:hover:bg-white/5 transition-colors"
                        >
                          <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{f.label}</td>
                          <td className="px-3 py-2 font-mono tabular-nums text-slate-500 dark:text-slate-400">
                            {f.start}:{f.end}
                          </td>
                          <td className="px-3 py-2 font-mono whitespace-pre bg-white/40 dark:bg-slate-950/50">
                            [{f.rawSlice}]
                          </td>
                          <td className="px-3 py-2 font-mono">{f.value || 'NULL'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {tab === 'diagnostics' && (
                <div className="space-y-3 text-xs">
                  <div className="glass-subsurface border rounded-[14px] p-4 space-y-2">
                    <div className="font-semibold text-sm text-slate-900 dark:text-slate-100">Parser Diagnostics</div>
                    {diagnostics.length === 0 ? (
                      <p className="text-slate-500 dark:text-slate-400">No warnings reported during fixed-width parsing.</p>
                    ) : (
                      <ul className="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-300">
                        {diagnostics.map((d, idx) => (
                          <li key={idx}>{d}</li>
                        ))}
                      </ul>
                    )}
                  </div>
                </div>
              )}

              {tab === 'lifecycle' && (
                <div className="glass-subsurface border rounded-[14px] p-5">
                  <div className="text-sm font-semibold text-slate-900 dark:text-slate-100 mb-4">
                    Processing & Rating Audit Trail
                  </div>
                  <ol className="smdr-tl text-xs">
                    <li>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">1. Received by Collector</div>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                        Source: {firstLeg?.source_type || 'Unavailable'} · {formatTimestamp(firstLeg?.received_at || data.call.started_at)} · Raw #{firstLeg?.raw_record_id ?? '—'}
                      </div>
                    </li>
                    <li>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">2. Fixed-Width Profile Parsed</div>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                        Profile: <span className="font-mono">{firstLeg?.parser_profile || 'level2_207'}</span> · {parsedFields.length} fields extracted · {data.call.leg_count} leg(s) correlated
                      </div>
                    </li>
                    <li>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">3. Philippine Number Classified</div>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5">
                        {data.call.direction} · {data.call.destination_type} · {data.call.classification_reason}
                      </div>
                    </li>
                    <li>
                      <div className="font-semibold text-slate-900 dark:text-slate-100">4. Tariff Rated & Priced</div>
                      <div className="text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                        Status: {data.call.billing_status} · Base {formatPhp(data.call.base_cost_centavos)} · Charge {formatPhp(data.call.subscriber_charge_centavos)} · Rated {latestCharge ? formatTimestamp(latestCharge.rated_at) : '—'}
                      </div>
                    </li>
                  </ol>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
