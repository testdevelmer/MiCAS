import {
  ChevronLeft,
  ChevronRight,
  Download,
  Filter,
  RefreshCw,
  ScrollText,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiDownload, apiFetch, formatTimestamp } from '../lib/api.ts';
import { localIsoDate } from '../lib/date.ts';
import type { AuditLogActorOption, AuditLogEntry, AuditLogResponse } from '../types/smdr.ts';

interface AuditLogsViewProps {
  currentUsername: string;
}

type AuditScope = 'all' | 'others' | 'mine';

const CATEGORY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'all', label: 'All Modules' },
  { value: 'users', label: 'Users & Access' },
  { value: 'tariffs', label: 'Tariff Plans & Rates' },
  { value: 'accounting', label: 'Call Accounting' },
  { value: 'pbx', label: 'PBX & SMDR' },
  { value: 'organization', label: 'Organization & Trunks' },
  { value: 'reports', label: 'Reports & Schedules' },
  { value: 'alerts', label: 'Alerts & Rules' },
  { value: 'system', label: 'System & Backups' },
  { value: 'auth', label: 'Sign-In & Setup' },
];

export function AuditLogsView({ currentUsername }: AuditLogsViewProps) {
  const [items, setItems] = useState<AuditLogEntry[]>([]);
  const [total, setTotal] = useState(0);
  const results = useRef<HTMLDivElement>(null);
  const [throughId, setThroughId] = useState<number>();
  const [page, setPage] = useState(1);
  const [summary, setSummary] = useState<AuditLogResponse['summary']>({
    totalEvents: 0,
    otherUsersEvents: 0,
    changeEvents: 0,
    otherUsersChangeEvents: 0,
    distinctActors: 0,
  });
  const [actors, setActors] = useState<AuditLogActorOption[]>([]);

  const [scope, setScope] = useState<AuditScope>('all');
  const [selectedUser, setSelectedUser] = useState('');
  const [category, setCategory] = useState('all');
  const [excludeLogins, setExcludeLogins] = useState(false);
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');

  const [loading, setLoading] = useState(true);
  const [summaryLoaded, setSummaryLoaded] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const [exportError, setExportError] = useState('');
  const listRequest = useRef<AbortController | null>(null);
  const loadSeqRef = useRef(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => setDebouncedSearch(search), 250);
    return () => clearTimeout(timer);
  }, [search]);

  function buildFilterQuery(targetPage?: number, fresh = false) {
    const qs = new URLSearchParams({
      scope,
      category,
    });
    if (!fresh && throughId !== undefined) qs.set('throughId', String(throughId));
    if (targetPage !== undefined) {
      qs.set('page', String(targetPage));
      qs.set('limit', '30');
    }
    if (selectedUser !== '') qs.set('username', selectedUser);
    if (excludeLogins) qs.set('excludeLogins', '1');
    if (startDate) qs.set('startDate', startDate);
    if (endDate) qs.set('endDate', endDate);
    if (debouncedSearch.trim()) qs.set('search', debouncedSearch.trim());
    return qs;
  }

  async function loadAuditLogs(targetPage = page, fresh = false) {
    const seq = ++loadSeqRef.current;
    listRequest.current?.abort();
    const controller = new AbortController();
    listRequest.current = controller;
    if (fresh) {
      setThroughId(undefined);
      setExportError('');
    }
    setLoading(true);
    setErrorMsg('');
    try {
      const qs = buildFilterQuery(targetPage, fresh);
      const res = await apiFetch<AuditLogResponse>(`/api/v1/audit-logs?${qs}`, { signal: controller.signal });
      if (seq !== loadSeqRef.current) return;
      setThroughId(res.throughId);
      setItems(res.items);
      setTotal(res.total);
      setPage(res.page);
      setSummary(res.summary);
      setActors(res.actors);
      setSummaryLoaded(true);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setItems([]);
      setPage(targetPage);
      setTotal(0);
      setSummaryLoaded(false);
      setErrorMsg(err instanceof Error ? err.message : 'Unable to load audit logs');
    } finally {
      if (seq === loadSeqRef.current) {
        listRequest.current = null;
        setLoading(false);
      }
    }
  }

  useEffect(() => {
    loadAuditLogs(1, true);
    return () => {
      loadSeqRef.current++;
      listRequest.current?.abort();
    };
  }, [scope, selectedUser, category, excludeLogins, startDate, endDate, debouncedSearch]);

  const filtersPending = loading || search !== debouncedSearch;
  async function handleExportCsv() {
    if (filtersPending || exporting || total === 0) return;
    const exportSeq = loadSeqRef.current;
    setExporting(true);
    setExportError('');
    try {
      const qs = buildFilterQuery();
      const stamp = localIsoDate();
      await apiDownload(`/api/v1/audit-logs/export?${qs}`, `smdr-audit-logs-${stamp}.csv`);
    } catch (err) {
      if (!mountedRef.current) return;
      const message = err instanceof Error ? err.message : 'Unable to download CSV.';
      setExportError(exportSeq === loadSeqRef.current
        ? `CSV export failed. ${message}`
        : `Earlier CSV export failed. ${message} Check your filters before exporting again.`);
    } finally {
      if (mountedRef.current) setExporting(false);
    }
  }

  function goToAuditPage(targetPage: number) {
    results.current?.focus({ preventScroll: true });
    results.current?.scrollIntoView({ block: 'start' });
    void loadAuditLogs(targetPage);
  }

  function handleResetFilters() {
    setScope('all');
    setSelectedUser('');
    setCategory('all');
    setExcludeLogins(false);
    setStartDate('');
    setEndDate('');
    setSearch('');
    setDebouncedSearch('');
  }

  const totalPages = Math.max(1, Math.ceil(total / 30));
  const othersSelected = scope === 'others' && selectedUser === '' && excludeLogins;
  const changesSelected = scope === 'all' && selectedUser === '' && excludeLogins;
  const totalSelected = scope === 'all' && selectedUser === '' && !excludeLogins;
  const hasFilters =
    scope !== 'all' ||
    selectedUser !== '' ||
    category !== 'all' ||
    excludeLogins ||
    startDate !== '' ||
    endDate !== '' ||
    search.trim() !== '';

  return (
    <div className="space-y-4 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">Audit Logs</h1>
          <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
            Track security, configuration, billing, user access, and system changes made by other operators and your current session ({currentUsername}).
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => loadAuditLogs(1, true)}
            disabled={filtersPending}
            className="glass-btn-secondary p-2 shrink-0 disabled:opacity-60"
            title="Refresh audit logs"
            aria-label="Refresh audit logs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            disabled={exporting || filtersPending || total === 0}
            className="glass-btn-secondary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium whitespace-nowrap shrink-0 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            <span>{exporting ? 'Exporting...' : total > 5000 ? 'Export latest 5,000 (CSV)' : 'Export CSV'}</span>
          </button>
        </div>
      </div>

      {exportError && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs rounded-[14px] border border-red-400/40 bg-red-500/15 text-red-900 dark:text-red-200">
          <span>{exportError}</span>
          <button type="button" onClick={() => setExportError('')} className="underline">Dismiss export error</button>
        </div>
      )}

      {/* Summary Metrics Strip */}
      {loading ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="glass-panel p-4 h-24 animate-pulse" />
          ))}
        </div>
      ) : summaryLoaded ? (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
          <button
            aria-pressed={othersSelected}
            type="button"
            onClick={() => {
              setScope('others');
              setExcludeLogins(true);
              setSelectedUser('');
            }}
            className={`glass-panel p-4 text-left transition-all cursor-pointer ${
              othersSelected
                ? 'ring-2 ring-[var(--dashboard-accent)]/70'
                : 'hover:bg-white/75 dark:hover:bg-white/[0.06]'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span className="font-medium">Others’ changes</span>
              <UserCheck className="w-4 h-4 text-[var(--dashboard-accent)] shrink-0" aria-hidden="true" />
            </div>
            <div className="mt-2 text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100">
              {summary.otherUsersChangeEvents.toLocaleString()}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
              {summary.otherUsersEvents.toLocaleString()} {summary.otherUsersEvents === 1 ? 'event' : 'events'} incl. logins
            </div>
          </button>

          <button
            aria-pressed={changesSelected}
            type="button"
            onClick={() => {
              setScope('all');
              setSelectedUser('');
              setExcludeLogins(true);
            }}
            className={`glass-panel p-4 text-left transition-all cursor-pointer ${
              changesSelected
                ? 'ring-2 ring-[var(--dashboard-accent)]/70'
                : 'hover:bg-white/75 dark:hover:bg-white/[0.06]'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span className="font-medium">All changes</span>
              <ShieldCheck className="w-4 h-4 text-sky-700 dark:text-sky-300 shrink-0" aria-hidden="true" />
            </div>
            <div className="mt-2 text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100">
              {summary.changeEvents.toLocaleString()}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Excludes sign-ins and sign-outs
            </div>
          </button>

          <button
            aria-pressed={totalSelected}
            type="button"
            onClick={() => {
              setScope('all');
              setSelectedUser('');
              setExcludeLogins(false);
            }}
            className={`glass-panel p-4 text-left transition-all cursor-pointer ${
              totalSelected
                ? 'ring-2 ring-[var(--dashboard-accent)]/70'
                : 'hover:bg-white/75 dark:hover:bg-white/[0.06]'
            }`}
          >
            <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span className="font-medium">Total events</span>
              <ScrollText className="w-4 h-4 text-purple-700 dark:text-purple-300 shrink-0" aria-hidden="true" />
            </div>
            <div className="mt-2 text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100">
              {summary.totalEvents.toLocaleString()}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Before operator filters
            </div>
          </button>

          <div className="glass-panel p-4">
            <div className="flex items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
              <span className="font-medium">Operators</span>
              <Users className="w-4 h-4 text-emerald-700 dark:text-emerald-300 shrink-0" aria-hidden="true" />
            </div>
            <div className="mt-2 text-2xl font-bold font-display tabular-nums text-slate-900 dark:text-slate-100">
              {summary.distinctActors.toLocaleString()}
            </div>
            <div className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
              Distinct accounts
            </div>
          </div>
        </div>
      ) : null}

      {/* Filter Bar */}
      <div className="glass-panel p-4 space-y-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="glass-seg" role="group" aria-label="Audit log operator scope">
            {(
              [
                ['others', 'Other Users Only'],
                ['all', 'All Users'],
                ['mine', 'My Activity'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val}
                type="button"
                aria-pressed={scope === val}
                onClick={() => {
                  setScope(val);
                  if (val === 'others' || val === 'mine') {
                    setSelectedUser('');
                  }
                }}
                className="glass-seg-btn text-slate-700 dark:text-slate-300 whitespace-nowrap"
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            aria-pressed={excludeLogins}
            onClick={() => setExcludeLogins((v) => !v)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-[11px] border transition-colors whitespace-nowrap ${
              excludeLogins
                ? 'bg-[var(--accent-primary)] text-white border-[var(--accent-primary)]'
                : 'glass-btn-secondary text-slate-700 dark:text-slate-300'
            }`}
          >
            <Filter className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Changes Only (Hide Logins)</span>
          </button>

          <div className="relative flex-1 min-w-[220px]">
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
                    loadAuditLogs(1, true);
                  }
                }
              }}
              aria-label="Search audit logs"
              placeholder="Search action, target, username, or change details..."
              className="glass-input w-full pl-9 pr-8 py-1.5 text-xs"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute right-2.5 top-2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200"
                aria-label="Clear audit search"
              >
                <X className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <select
            value={selectedUser}
            onChange={(e) => {
              const nextUser = e.target.value;
              setSelectedUser(nextUser);
              if (nextUser !== '') {
                setScope('all');
              }
            }}
            aria-label="Filter by operator"
            className="glass-input max-w-full min-w-0 px-2.5 py-1.5 text-xs max-sm:w-full"
          >
            <option value="">All Operators</option>
            {actors.map((a) => (
              <option key={a.username} value={a.username}>
                {a.fullName ? `${a.fullName} (${a.username})` : a.username}
                {a.isOtherUser ? '' : ' (You)'} · {a.eventCount}
              </option>
            ))}
          </select>

          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            aria-label="Filter by module category"
            className="glass-input max-w-full min-w-0 px-2.5 py-1.5 text-xs max-sm:w-full"
          >
            {CATEGORY_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <div className="date-range grid w-full grid-cols-[auto_minmax(0,1fr)] sm:flex sm:w-auto items-center gap-1.5 text-xs text-slate-600 dark:text-slate-400">
            <span>From (UTC)</span>
            <input
              type="date"
              value={startDate}
              max={endDate || undefined}
              onChange={(e) => setStartDate(e.target.value)}
              aria-label="Audit log start date (UTC)"
              className="glass-input min-w-0 w-full sm:w-auto px-2 py-1 text-xs font-mono"
            />
            <span>To (UTC)</span>
            <input
              type="date"
              value={endDate}
              min={startDate || undefined}
              onChange={(e) => setEndDate(e.target.value)}
              aria-label="Audit log end date (UTC)"
              className="glass-input min-w-0 w-full sm:w-auto px-2 py-1 text-xs font-mono"
            />
          </div>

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
      </div>

      {errorMsg && (
        <div role="alert" className="px-4 py-2.5 text-xs rounded-[14px] border border-red-400/40 bg-red-500/15 backdrop-blur-sm text-red-900 dark:text-red-200">
          {errorMsg}{' '}
          <button type="button" disabled={filtersPending} onClick={() => loadAuditLogs(page)} className="underline">
            Retry loading events
          </button>
        </div>
      )}

      {/* Audit Event Table */}
      <div className="glass-panel overflow-hidden @container">
        <div ref={results} tabIndex={0} role="region" aria-label="Audit events table" className="scroll-mt-24 overflow-x-auto">
          <table aria-label="Audit events" aria-busy={loading} className="w-full text-xs @max-[850px]:block">
            <thead className="@max-[850px]:sr-only glass-subsurface border-b text-slate-600 dark:text-slate-400">
              <tr>
                <th className="text-left px-4 py-2.5 font-medium whitespace-nowrap">Timestamp (UTC)</th>
                <th className="text-left px-4 py-2.5 font-medium whitespace-nowrap">Operator</th>
                <th className="text-left px-4 py-2.5 font-medium whitespace-nowrap">Action &amp; Target</th>
                <th className="text-left px-4 py-2.5 font-medium">Change Details</th>
              </tr>
            </thead>
            <tbody className="@max-[850px]:block divide-y divide-slate-200/50 dark:divide-white/10">
              {loading ? (
                [1, 2, 3, 4, 5].map((n) => (
                  <tr key={n}>
                    <td colSpan={4} className="px-4 py-3">
                      <div className="h-5 rounded-lg bg-slate-200/60 dark:bg-white/10 animate-pulse" />
                    </td>
                  </tr>
                ))
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={4} className="px-4 py-8 text-center text-slate-500 dark:text-slate-400">
                    <div>{summaryLoaded ? 'No audit events matched your active filters.' : 'Audit results unavailable.'}</div>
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
                items.map((log) => (
                  <tr key={log.id} className="hover:bg-white/45 dark:hover:bg-white/5 transition-colors align-top @max-[850px]:grid @max-[850px]:gap-2 @max-[850px]:py-3 @max-[850px]:[&>td]:py-0">
                    <td className="px-4 py-2.5 font-mono tabular-nums text-slate-700 dark:text-slate-300 @max-[850px]:flex @max-[850px]:flex-wrap @max-[850px]:justify-between">
                      <div>{formatTimestamp(log.created_at)}<span className="@min-[850px]:hidden"> UTC</span></div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400">#{log.id}</div>
                    </td>
                    <td className="px-4 py-2.5 min-w-0">
                      <div className="font-medium text-slate-900 dark:text-slate-100">
                        {log.actor_full_name || log.username}
                        {!log.is_other_user && (
                          <span className="ml-1.5 text-[11px] font-normal text-slate-500 dark:text-slate-400">(You)</span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-600 dark:text-slate-400">
                        <span className={log.is_other_user ? 'text-[var(--dashboard-accent)] font-medium' : ''}>
                          {log.username}
                        </span>
                        {log.actor_role ? ` · ${log.actor_role}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 min-w-0">
                      <div className="font-mono font-semibold text-slate-900 dark:text-slate-100">{log.action}</div>
                      <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400">
                        {log.entity_type}
                        {log.entity_id ? ` · #${log.entity_id}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-slate-700 dark:text-slate-300 @min-[850px]:min-w-[260px]">
                      {log.details}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-3 border-t border-slate-200/60 dark:border-white/10 flex flex-wrap gap-2 items-center justify-between text-xs text-slate-600 dark:text-slate-400">
          <span role="status" className="tabular-nums">
            {loading ? 'Loading audit events…' : summaryLoaded ? (
              <>Showing {items.length} of {total.toLocaleString()} audit events · Page {page} of {totalPages}
                {!!throughId && <span className="block">Through event #{throughId} · Refresh for newer events</span>}
              </>
            ) : null}
          </span>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={filtersPending || page <= 1}
              onClick={() => goToAuditPage(page - 1)}
              className="glass-btn-secondary p-2.5 disabled:opacity-40"
              aria-label="Previous audit page"
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
            <button
              type="button"
              disabled={filtersPending || page >= totalPages}
              onClick={() => goToAuditPage(page + 1)}
              className="glass-btn-secondary p-2.5 disabled:opacity-40"
              aria-label="Next audit page"
            >
              <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
