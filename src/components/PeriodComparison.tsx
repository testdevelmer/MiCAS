import { useEffect, useState } from 'react';
import { apiFetch, formatPhp, formatTimestamp } from '../lib/api.ts';
import type { CallRecordRow, ReportSettings } from '../types/smdr.ts';
import { CallDetailDrawer } from './CallDetailDrawer.tsx';

const metrics = [
  { id: 'calls', label: 'Call volume', currency: false },
  { id: 'carrierCost', label: 'Carrier cost', currency: true },
  { id: 'internalCharges', label: 'Internal charges', currency: true },
  { id: 'unanswered', label: 'Unanswered calls', currency: false },
] as const;
type Metric = typeof metrics[number]['id'];
type Period = 'current' | 'previous';
type Totals = Record<Metric, number>;
type Window = { startDate: string; endDate: string; totals: Totals };
type Comparison = Record<Period, Window>;
type Drilldown = { items: CallRecordRow[]; total: number; page: number; limit: number };

export function PeriodComparison({ filters, reportType = 'detailed_calls', refreshKey = 0 }: {
  filters: ReportSettings; reportType?: string; refreshKey?: number;
}) {
  const request = JSON.stringify({ reportType, filters });
  const validRange = filters.startDate && filters.endDate && filters.startDate <= filters.endDate;
  const [comparison, setComparison] = useState<Comparison | null>(null);
  const [drilldown, setDrilldown] = useState<Drilldown | null>(null);
  const [metric, setMetric] = useState<Metric | null>(null);
  const [period, setPeriod] = useState<Period>('current');
  const [page, setPage] = useState(1);
  const [callId, setCallId] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [drillError, setDrillError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setComparison(null);
    setMetric(null);
    setError('');
    if (validRange) {
      apiFetch<Comparison>('/api/v1/reports/compare', { method: 'POST', body: request, signal: controller.signal })
        .then((result) => { if (!controller.signal.aborted) setComparison(result); })
        .catch((err) => { if (!controller.signal.aborted) setError(err.message); });
    }
    return () => controller.abort();
  }, [request, validRange, refreshKey]);

  useEffect(() => {
    setDrilldown(null);
    setDrillError('');
    if (!metric || !comparison) return;
    const controller = new AbortController();
    const body = JSON.stringify({ ...JSON.parse(request), metric, period, page });
    apiFetch<Drilldown>('/api/v1/reports/compare', { method: 'POST', body, signal: controller.signal })
      .then((result) => { if (!controller.signal.aborted) setDrilldown(result); })
      .catch((err) => { if (!controller.signal.aborted) setDrillError(err.message); });
    return () => controller.abort();
  }, [request, metric, period, page, comparison]);

  return (
    <>
      <section aria-label="Previous period comparison" className="glass-panel space-y-3 rounded-[18px] p-4 text-xs">
        <h2 className="text-sm font-semibold">Previous period comparison</h2>
        {!validRange && <p>Select both report dates to compare with the preceding period of equal length.</p>}
        {error && <p role="alert">{error}</p>}
        {validRange && !comparison && !error && <p>Loading comparison…</p>}
        {comparison && (
          <>
            <p className="text-slate-600 dark:text-slate-400">
              {comparison.current.startDate} to {comparison.current.endDate} vs {comparison.previous.startDate} to {comparison.previous.endDate}
            </p>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              {metrics.map(({ id, label, currency }) => {
                const current = comparison.current.totals[id];
                const previous = comparison.previous.totals[id];
                const delta = current - previous;
                const format = (n: number) => currency ? formatPhp(n) : n.toLocaleString();
                return (
                  <button key={id} type="button" aria-pressed={metric === id}
                    className="glass-btn-secondary rounded-xl p-3 text-left"
                    onClick={() => { setMetric(id); setPeriod('current'); setPage(1); }}>
                    <span className="block font-semibold">{label}</span>
                    <span className="block text-base font-semibold tabular-nums">{delta > 0 ? '+' : ''}{format(delta)}</span>
                    <span className="block text-slate-600 dark:text-slate-400">{format(current)} vs {format(previous)}</span>
                  </button>
                );
              })}
            </div>
            {metric && (
              <div className="space-y-2 border-t border-[var(--glass-line)] pt-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold">{metrics.find((item) => item.id === metric)?.label} · Contributing records</h3>
                  <div className="glass-seg">
                    {(['current', 'previous'] as const).map((item) => (
                      <button type="button" key={item} className="glass-seg-btn" aria-pressed={period === item}
                        onClick={() => { setPeriod(item); setPage(1); }}>
                        {item === 'current' ? 'Current' : 'Previous'}
                      </button>
                    ))}
                  </div>
                </div>
                {drillError && <p role="alert">{drillError}</p>}
                {!drilldown && !drillError && <p>Loading records…</p>}
                {drilldown?.items.length === 0 && <p>No contributing calls in this period.</p>}
                {!!drilldown?.items.length && (
                  <ul className="max-h-64 divide-y divide-[var(--glass-line)] overflow-auto">
                    {drilldown.items.map((call) => (
                      <li key={call.id}>
                        <button type="button" className="w-full px-2 py-2 text-left hover:bg-[var(--glass-hover)]"
                          onClick={() => setCallId(call.id)}>
                          <span className="font-semibold">#{call.id} · {call.calling_party} → {call.called_party}</span>
                          <span className="mx-2">{formatTimestamp(call.started_at)} · {call.outcome}</span>
                          {metric === 'carrierCost' && <span>{formatPhp(call.base_cost_centavos)}</span>}
                          {metric === 'internalCharges' && <span>{formatPhp(call.subscriber_charge_centavos)}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {drilldown && drilldown.total > drilldown.limit && (
                  <div className="flex items-center gap-2">
                    <button type="button" className="glass-btn-secondary px-2 py-1" disabled={page === 1}
                      onClick={() => setPage(page - 1)}>Previous page</button>
                    <span>Page {page} of {Math.ceil(drilldown.total / drilldown.limit)}</span>
                    <button type="button" className="glass-btn-secondary px-2 py-1" disabled={page * drilldown.limit >= drilldown.total}
                      onClick={() => setPage(page + 1)}>Next page</button>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </section>
      <CallDetailDrawer callId={callId} onClose={() => setCallId(null)} />
    </>
  );
}
