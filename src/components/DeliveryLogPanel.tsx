import { RefreshCw, RotateCcw } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, formatTimestamp } from '../lib/api.ts';

interface DeliveryItem {
  id: number;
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
}

interface DeliveryLogPanelProps {
  canRetry: boolean;
  refreshKey?: number;
}

const STATUS_STYLE: Record<DeliveryItem['status'], string> = {
  sent: 'text-emerald-700 dark:text-emerald-400',
  pending: 'text-sky-700 dark:text-sky-300',
  retrying: 'text-amber-700 dark:text-amber-300',
  failed: 'text-red-700 dark:text-red-300',
};

export function DeliveryLogPanel({ canRetry, refreshKey = 0 }: DeliveryLogPanelProps) {
  const [items, setItems] = useState<DeliveryItem[]>([]);
  const [total, setTotal] = useState(0);
  const [counts, setCounts] = useState({ pending: 0, retrying: 0, sent: 0, failed: 0 });
  const [statusFilter, setStatusFilter] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [eventFilter, setEventFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [retryingId, setRetryingId] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [notice, setNotice] = useState('');
  const pageSize = 15;
  const requestRef = useRef<AbortController | null>(null);
  const [refresh, setRefresh] = useState(0);

  const loadDeliveries = useCallback(async () => {
    requestRef.current?.abort();
    const request = new AbortController();
    requestRef.current = request;
    setLoading(true);
    setErrorMsg('');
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
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load delivery logs.');
    } finally {
      if (!request.signal.aborted) setLoading(false);
    }
  }, [page, statusFilter, channelFilter, eventFilter]);

  useEffect(() => {
    void loadDeliveries();
    return () => requestRef.current?.abort();
  }, [loadDeliveries, refreshKey, refresh]);

  async function handleRetry(id: number) {
    setErrorMsg('');
    setNotice('');
    setRetryingId(id);
    try {
      const res = await apiFetch<{ delivery: DeliveryItem }>(`/api/v1/notifications/deliveries/${id}/retry`, {
        method: 'POST',
      });
      setNotice(
        res.delivery.status === 'sent'
          ? `Delivery #${id} succeeded on retry.`
          : `Retry attempted for #${id}: ${res.delivery.status}${res.delivery.last_error ? ` (${res.delivery.last_error})` : ''}.`
      );
      setRefresh(value => value + 1);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Manual retry failed.');
    } finally {
      setRetryingId(null);
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <section className="glass-panel rounded-[18px] overflow-hidden text-xs">
      <div className="px-4 py-3.5 border-b border-[var(--glass-line)] flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
            Notification delivery log &amp; retries
          </h2>
          <p className="text-xs text-slate-600 dark:text-slate-400">
            SMTP and webhook delivery attempts with automatic exponential backoff (up to 3 tries) and manual retry.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[11px] font-mono tabular-nums text-slate-600 dark:text-slate-400">
            {counts.sent} sent · {counts.pending + counts.retrying} queued ·{' '}
            <span className={counts.failed > 0 ? 'text-red-700 dark:text-red-300 font-semibold' : ''}>
              {counts.failed} failed
            </span>
          </span>
          <button
            type="button"
            onClick={() => void loadDeliveries()}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[10px] font-medium"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {(notice || errorMsg) && (
        <div className="px-4 pt-3 space-y-2">
          {notice && <div className="glass-notice px-3 py-1.5 rounded-[10px] text-slate-900 dark:text-slate-100">{notice}</div>}
          {errorMsg && (
            <div className="px-3 py-1.5 rounded-[10px] border border-red-400/40 bg-red-500/15 text-red-900 dark:text-red-200">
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
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead className="glass-subsurface text-slate-600 dark:text-slate-400 border-b border-[var(--glass-line)]">
            <tr>
              <th className="text-left px-4 py-2 font-medium">Time (UTC)</th>
              <th className="text-left px-3 py-2 font-medium">Channel / Event</th>
              <th className="text-left px-3 py-2 font-medium">Target &amp; subject</th>
              <th className="text-center px-3 py-2 font-medium">Attempts</th>
              <th className="text-left px-3 py-2 font-medium">Status &amp; error</th>
              {canRetry && <th className="text-right px-4 py-2 font-medium">Action</th>}
            </tr>
          </thead>
          <tbody className="divide-y divide-[var(--glass-line)]">
            {loading && items.length === 0 ? (
              <tr>
                <td colSpan={canRetry ? 6 : 5} className="px-4 py-6 text-center text-slate-500 dark:text-slate-400">
                  Loading delivery log…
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
                <tr key={item.id} className="align-top hover:bg-[var(--glass-hover)]">
                  <td className="px-4 py-2 font-mono tabular-nums whitespace-nowrap text-slate-600 dark:text-slate-400">
                    {formatTimestamp(item.created_at)}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <div className="uppercase font-mono font-semibold text-slate-900 dark:text-slate-100">
                      {item.channel}
                    </div>
                    <div className="text-[11px] capitalize text-slate-500 dark:text-slate-400">
                      {item.event_type}
                    </div>
                  </td>
                  <td className="px-3 py-2 max-w-xs">
                    <div className="font-mono text-slate-900 dark:text-slate-100 truncate">{item.target}</div>
                    <div className="text-[11px] text-slate-600 dark:text-slate-400 truncate">{item.subject}</div>
                  </td>
                  <td className="px-3 py-2 text-center font-mono tabular-nums whitespace-nowrap text-slate-700 dark:text-slate-300">
                    {item.attempts}/{item.max_attempts}
                  </td>
                  <td className="px-3 py-2 max-w-xs">
                    <div className={`font-semibold capitalize ${STATUS_STYLE[item.status]}`}>
                      {item.status}
                      {item.response_code ? ` (HTTP ${item.response_code})` : ''}
                    </div>
                    {item.last_error && (
                      <div className="text-[11px] text-red-700 dark:text-red-300 mt-0.5 break-words">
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
                      {item.status !== 'sent' && (
                        <button
                          type="button"
                          disabled={retryingId !== null || loading}
                          onClick={() => void handleRetry(item.id)}
                          className="glass-btn-secondary inline-flex items-center gap-1 px-2.5 py-1 rounded-[8px] text-[11px] font-medium"
                        >
                          <RotateCcw className="w-3 h-3" />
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

      {total > pageSize && (
        <div className="px-4 py-2.5 border-t border-[var(--glass-line)] flex items-center justify-between text-slate-600 dark:text-slate-400">
          <span>
            Showing {(page - 1) * pageSize + 1}–{Math.min(page * pageSize, total)} of {total}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="glass-btn-secondary px-2.5 py-1 rounded-[8px] disabled:opacity-50"
            >
              Previous
            </button>
            <span className="font-mono tabular-nums">
              {page} / {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="glass-btn-secondary px-2.5 py-1 rounded-[8px] disabled:opacity-50"
            >
              Next
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
