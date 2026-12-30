import { RefreshCw, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, formatTimestamp } from '../lib/api.ts';

interface DeliveryItem {
  revision: string;
  manual_retries: number;
  id: number;
  webhook_id: number | null;
  channel: 'smtp' | 'sendmail' | 'webhook';
  event_type: 'report' | 'alert' | 'collector' | 'test';
  target: string;
  subject: string;
  status: 'pending' | 'retrying' | 'sent' | 'failed';
  attempts: number;
  max_attempts: number;
  next_attempt_at: string;
  last_error: string | null;
  response_code: number | null;
  created_at: string;
  sent_at: string | null;
  retired_at: string | null;
}

interface DeliveryLogPanelProps {
  canRetry: boolean;
  refreshKey?: number;
  onRetry?: () => void;
}

const STATUS_STYLE: Record<DeliveryItem['status'], string> = {
  sent: 'text-emerald-700 dark:text-emerald-400',
  pending: 'text-sky-700 dark:text-sky-300',
  retrying: 'text-amber-700 dark:text-amber-300',
  failed: 'text-red-700 dark:text-red-300',
};

export function DeliveryLogPanel({ canRetry, refreshKey = 0, onRetry }: DeliveryLogPanelProps) {
  const [items, setItems] = useState<DeliveryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({ pending: 0, retrying: 0, sent: 0, failed: 0 });
  const [statusFilter, setStatusFilter] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [eventFilter, setEventFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [notice, setNotice] = useState('');
  const pageSize = 15;
  const feedback = useRef<HTMLDivElement>(null);
  const tableRegion = useRef<HTMLDivElement>(null);

  function goToPage(next: number) {
    setPage(next);
    tableRegion.current?.focus({ preventScroll: true });
    tableRegion.current?.scrollIntoView({ block: 'start' });
  }
  const requestRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const [refresh, setRefresh] = useState(0);

  const loadDeliveries = useCallback(async () => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setLoading(true);
    setLoadError('');
    try {
      const qs = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (statusFilter !== 'all') qs.set('status', statusFilter);
      if (channelFilter !== 'all') qs.set('channel', channelFilter);
      if (eventFilter !== 'all') qs.set('eventType', eventFilter);
      const res = await apiFetch<{
        page: number;
        items: DeliveryItem[];
        total: number;
        counts: { pending: number; retrying: number; sent: number; failed: number };
      }>(`/api/v1/notifications/deliveries?${qs.toString()}`, { signal: request.signal });
      if (request.signal.aborted) return;
      setPage(res.page);
      setItems(res.items);
      setTotal(res.total);
      setCounts(res.counts);
    } catch (err) {
      if (request.signal.aborted) return;
      setItems([]);
      setTotal(0);
      setLoadError(err instanceof Error ? err.message : 'Unable to load delivery logs.');
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [page, statusFilter, channelFilter, eventFilter]);

  useEffect(() => {
    mountedRef.current = true;
    void loadDeliveries();
    return () => {
      mountedRef.current = false;
      requestRef.current?.abort();
    };
  }, [loadDeliveries, refreshKey, refresh]);

  useEffect(() => {
    if (!feedback.current || document.activeElement !== document.body) return;
    feedback.current.focus({ preventScroll: true });
    feedback.current.scrollIntoView({ block: 'nearest' });
  }, [notice, errorMsg]);

  async function handleRetry({ id, revision }: DeliveryItem) {
    if (retryingId !== null || loading) return;
    setErrorMsg('');
    setNotice('');
    setRetryingId(id);
    try {
      const res = await apiFetch<{ delivery: Pick<DeliveryItem, 'status' | 'last_error'> }>(`/api/v1/notifications/deliveries/${id}/retry`, {
        method: 'POST',
        body: JSON.stringify({ expectedRevision: revision }),
      });
      if (!mountedRef.current) return;
      setNotice(
        res.delivery.status === 'sent'
          ? `Delivery #${id} succeeded on retry.`
          : `Retry attempted for #${id}: ${res.delivery.status}${res.delivery.last_error ? ` (${res.delivery.last_error})` : ''}.`
      );
    } catch (err) {
      if (mountedRef.current) {
        setErrorMsg(`Delivery #${id} — ${err instanceof Error ? err.message : 'Manual retry failed.'}`);
      }
    } finally {
      if (mountedRef.current) {
        setRetryingId(null);
        if (onRetry) onRetry();
        else setRefresh(value => value + 1);
      }
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <section aria-label="Notification delivery log" className="@container glass-panel rounded-[18px] overflow-hidden text-xs">
      <div className="px-4 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Notification delivery log &amp; retries
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            Deliveries across all sites. Counts include all matching pages. Manual retries restart the attempt count.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {!loading && !loadError && <span role="status" className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
            {counts.sent} sent · {counts.pending + counts.retrying} queued ·{' '}
            <span className={counts.failed > 0 ? 'text-red-700 dark:text-red-300 font-semibold' : ''}>
              {counts.failed} failed
            </span>
          </span>}
          <button
            type="button"
            disabled={loading}
            onClick={() => { setNotice(''); setErrorMsg(''); void loadDeliveries(); }}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[10px] font-medium disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {(notice || errorMsg) && (
        <div ref={feedback} tabIndex={-1} className="px-4 pt-3 space-y-2 scroll-mt-24 [overflow-wrap:anywhere]">
          {notice && <div role="status" className="glass-notice px-3 py-1.5 rounded-[10px] text-slate-900 dark:text-slate-100">{notice}</div>}
          {errorMsg && (
            <div role="alert" className="px-3 py-1.5 rounded-[10px] border border-red-400/40 bg-red-500/15 text-red-900 dark:text-red-200">
              {errorMsg}
            </div>
          )}
        </div>
      )}

      <div className="px-4 py-3 flex flex-wrap items-center gap-2 border-b border-[var(--glass-line)]">
        <select
          aria-label="Filter delivery status"
          value={statusFilter}
          onChange={(e) => {
            setNotice('');
            setErrorMsg('');
            setStatusFilter(e.target.value);
            setPage(1);
          }}
          className="glass-input px-2.5 py-1 rounded-[9px]"
        >
          <option value="all">All statuses</option>
          <option value="failed">Failed</option>
          <option value="retrying">Retrying</option>
          <option value="pending">Pending</option>
          <option value="sent">Sent</option>
        </select>
        <select
          aria-label="Filter delivery channel"
          value={channelFilter}
          onChange={(e) => {
            setNotice('');
            setErrorMsg('');
            setChannelFilter(e.target.value);
            setPage(1);
          }}
          className="glass-input px-2.5 py-1 rounded-[9px]"
        >
          <option value="all">All channels</option>
          <option value="smtp">SMTP</option>
          <option value="webhook">Webhook</option>
          <option value="sendmail">Sendmail</option>
        </select>
        <select
          aria-label="Filter event type"
          value={eventFilter}
          onChange={(e) => {
            setNotice('');
            setErrorMsg('');
            setEventFilter(e.target.value);
            setPage(1);
          }}
          className="glass-input px-2.5 py-1 rounded-[9px]"
        >
          <option value="all">All events</option>
          <option value="report">Scheduled reports</option>
          <option value="alert">Alert rules</option>
          <option value="collector">PBX collector</option>
          <option value="test">Tests</option>
        </select>
        {(statusFilter !== 'all' || channelFilter !== 'all' || eventFilter !== 'all') && (
          <button type="button" className="underline underline-offset-2" onClick={() => {
            setNotice('');
            setErrorMsg('');
            setPage(1);
            setStatusFilter('all');
            setChannelFilter('all');
            setEventFilter('all');
          }}>Clear filters</button>
        )}
      </div>

      <div ref={tableRegion} tabIndex={0} role="region" aria-label="Delivery attempts table" aria-busy={loading} className="overflow-x-auto scroll-mt-24">
        <table className="w-full text-xs @max-[760px]:block" aria-label="Delivery attempts">
          <thead className="@max-[760px]:sr-only glass-subsurface text-slate-600 dark:text-slate-400 border-b border-[var(--glass-line)]">
            <tr>
              <th className="text-left px-4 py-2 font-medium">Time (UTC)</th>
              <th className="text-left px-3 py-2 font-medium">Channel / Event</th>
              <th className="text-left px-3 py-2 font-medium">Target &amp; subject</th>
              <th className="text-center px-3 py-2 font-medium">Attempts</th>
              <th className="text-left px-3 py-2 font-medium">Status &amp; error</th>
              {canRetry && <th className="text-right px-4 py-2 font-medium">Action</th>}
            </tr>
          </thead>
          <tbody className="@max-[760px]:block divide-y divide-[var(--glass-line)]">
            {loading ? (
              <tr>
                <td colSpan={canRetry ? 6 : 5} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                  <span role="status">Loading delivery log…</span>
                </td>
              </tr>
            ) : loadError ? (
              <tr>
                <td colSpan={canRetry ? 6 : 5} className="p-4 text-center">
                  <span role="alert">{loadError}</span>
                  <button type="button" onClick={() => void loadDeliveries()} className="glass-btn-secondary ml-2 p-2">Retry loading</button>
                </td>
              </tr>
            ) : items.length === 0 ? (
              <tr>
                <td colSpan={canRetry ? 6 : 5} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                  No notification deliveries recorded for this filter.
                </td>
              </tr>
            ) : (
              items.map((item) => (
                <tr key={item.id} className="align-top hover:bg-[var(--glass-hover)] @max-[760px]:grid @max-[760px]:grid-cols-[minmax(0,1fr)_auto] @max-[760px]:gap-2 @max-[760px]:p-4 @max-[760px]:[&>td]:p-0">
                  <td className="@max-[760px]:col-span-full px-4 py-2 font-mono tabular-nums whitespace-nowrap text-slate-600 dark:text-slate-400">
                    {formatTimestamp(item.created_at)} <span className="@min-[760px]:hidden">UTC</span>
                  </td>
                  <td className="@max-[760px]:flex @max-[760px]:items-center @max-[760px]:gap-2 px-3 py-2 whitespace-nowrap">
                    <div className="uppercase font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {item.channel}
                    </div>
                    <div className="text-[11px] capitalize text-slate-500 dark:text-slate-400">
                      {item.event_type}
                    </div>
                  </td>
                  <td className="@max-[760px]:col-span-full @max-[760px]:max-w-none [overflow-wrap:anywhere] px-3 py-2 max-w-xs">
                    <div className="font-mono text-slate-900 dark:text-slate-100 [overflow-wrap:anywhere]">{item.target}</div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400 [overflow-wrap:anywhere]">{item.subject}</div>
                  </td>
                  <td className="@max-[760px]:col-start-2 @max-[760px]:row-start-2 px-3 py-2 text-center font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                    <span className="@min-[760px]:hidden">Attempts </span>{item.attempts}/{item.max_attempts}
                    {item.manual_retries > 0 && <div className="text-[11px]">Manual retries {item.manual_retries}</div>}
                  </td>
                  <td className="px-3 py-2 max-w-xs">
                    <div className={`font-semibold capitalize ${STATUS_STYLE[item.status]}`}>
                      {item.status}
                      {item.response_code ? ` (HTTP ${item.response_code})` : ''}
                    </div>
                    {item.last_error && (
                      <div className="text-[11px] text-red-700 dark:text-red-300 mt-0.5 [overflow-wrap:anywhere]">
                        {item.last_error}
                      </div>
                    )}
                    {item.status === 'retrying' && (
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">
                        Next attempt: {formatTimestamp(item.next_attempt_at)} UTC
                      </div>
                    )}
                  </td>
                  {canRetry && (
                    <td className="px-4 py-2 text-right whitespace-nowrap">
                      {item.status !== 'sent' && !item.retired_at && (item.channel !== 'webhook' || item.webhook_id) && (
                        <button
                          type="button"
                          aria-label={`${retryingId === item.id ? 'Retrying' : 'Retry'} delivery #${item.id} to ${item.target}`}
                          disabled={retryingId !== null || loading}
                          onClick={() => void handleRetry(item)}
                          className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-[8px] text-[11px] font-medium"
                        >
                          <RotateCcw className="w-3 h-3" aria-hidden="true" />
                          <span>{retryingId === item.id ? 'Retrying…' : 'Retry'}</span>
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {!loading && total > pageSize && (
        <nav aria-label="Delivery pages" className="px-4 py-2.5 border-t border-[var(--glass-line)] flex flex-wrap gap-2 items-center justify-between text-slate-600 dark:text-slate-400">
          <span>
            Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={loading || page <= 1}
              onClick={() => goToPage(page - 1)}
              className="glass-btn-secondary px-2.5 py-1 rounded-[8px] disabled:opacity-50"
            >
              Previous
            </button>
            <span className="font-mono tabular-nums">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={loading || page >= totalPages}
              onClick={() => goToPage(page + 1)}
              className="glass-btn-secondary px-2.5 py-1 rounded-[8px] disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </nav>
      )}
    </section>
  );
}
