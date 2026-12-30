import { Pause, Play, Terminal, Zap } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { apiFetch, formatDuration, formatTimestamp } from '../lib/api.ts';
import { parseServerUtcDate } from '../lib/date.ts';
import type { SmdrLiveCapture, SmdrLiveController, SmdrLiveSnapshot } from '../types/smdr.ts';

function getCollectorStatus(controller: SmdrLiveController): string {
  if (!controller.collection_enabled) return 'Collection disabled';
  if (controller.status !== 'connected') return 'Disconnected';
  return 'TCP connected';
}

export function getCollectorGuidance(controller: SmdrLiveController): string {
  if (!controller.collection_enabled) return 'Enable collection for this controller in PBX Systems.';
  if (controller.status !== 'connected') return 'Check the controller address, SMDR TCP port, and network reachability.';
  const lastRecordDate = parseServerUtcDate(controller.last_tcp_record_at);
  const lastConnectedDate = parseServerUtcDate(controller.last_connected_at);
  if (
    !lastRecordDate ||
    (lastConnectedDate && lastRecordDate.getTime() < lastConnectedDate.getTime())
  ) {
    return 'Waiting for a record on this connection. Complete a test call, then check SMDR Real Time Reporting and the MiVB setting for that call type.';
  }
  return 'If a completed call is missing, check whether MiVB reports that call type (incoming, outgoing, or internal).';
}

function CaptureResult({ capture }: { capture: SmdrLiveCapture }) {
  const { parsed, parseError } = capture;
  if (capture.parse_status === 'quarantined') {
    return (
      <div className="space-y-2 text-xs">
        <p className="font-semibold text-amber-700 dark:text-amber-300">Quarantined{parseError && ` · ${parseError.code}`}</p>
        <p>{parseError?.message ?? 'No saved error description is available.'}</p>
        <p className="text-slate-600 dark:text-slate-400">
          {parseError?.code === 'UNKNOWN_FORMAT_LENGTH'
            ? 'Compare the capture length and controller profile with the MiVB extended reporting settings.'
            : 'Use the parser error to identify which part of the raw capture needs review.'}
        </p>
      </div>
    );
  }
  if (!parsed) {
    return (
      <p className="text-xs text-slate-600 dark:text-slate-400">
        {capture.parse_status === 'pending' ? 'This capture is pending processing.' : 'No parsed record is stored for this capture.'}
      </p>
    );
  }

  const fields: Array<[string, string | null]> = [
    ['Calling party', parsed.callingParty],
    ['Called party', parsed.calledParty],
    ['Dialed digits', parsed.dialedDigits],
    ['Start time', formatTimestamp(parsed.startedAt)],
    ['Duration', formatDuration(parsed.durationSec)],
    ['Completion code', parsed.completionStatus],
    ['Time to answer', parsed.timeToAnswerSec === null ? null : `${parsed.timeToAnswerSec}s`],
    ['Trunk', parsed.trunkNumber],
    ['ANI', parsed.ani],
    ['DNIS', parsed.dnis],
    ['Call ID', parsed.callIdentifier],
    ['Account code', parsed.accountCode],
  ];

  return (
    <div className="space-y-3 text-xs">
      <p className="font-semibold text-emerald-700 dark:text-emerald-300">
        {parsed.recordType === 'call' ? 'Parsed call record' : `Parsed system record · ${parsed.recordType.replace(/_/g, ' ')}`}
      </p>
      {parsed.recordType === 'call' && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2 sm:grid-cols-3">
          {fields.map(([label, value]) => (
            <div key={label} className="min-w-0">
              <dt className="text-slate-600 dark:text-slate-400">{label}</dt>
              <dd className="break-words font-mono">{value || '—'}</dd>
            </div>
          ))}
        </dl>
      )}
      {parsed.diagnostics.length > 0 && (
        <ul aria-label="Parser diagnostics" className="space-y-1 text-slate-600 dark:text-slate-400">
          {parsed.diagnostics.map((message, index) => <li key={index}>{message}</li>)}
        </ul>
      )}
    </div>
  );
}

const LIVE_LIMIT = 35;

export function SmdrLiveVerification({
  siteFilter, refreshKey, canManageSmdr, burstSending, onEmitBurst,
}: {
  siteFilter: string;
  refreshKey: number;
  canManageSmdr: boolean;
  burstSending: boolean;
  onEmitBurst: () => void;
}) {
  const [snapshot, setSnapshot] = useState<{ filterKey: string; siteFilter: string; data: SmdrLiveSnapshot } | null>(null);
  const [selectedCapture, setSelectedCapture] = useState<{ filterKey: string; line: SmdrLiveCapture } | null>(null);
  const [pbxId, setPbxId] = useState('all');
  const [source, setSource] = useState('tcp');
  const [running, setRunning] = useState(true);
  const [failure, setFailure] = useState<{ filterKey: string; message: string } | null>(null);
  const lastSnapshot = useRef('');
  const filterKey = `${siteFilter}:${pbxId}:${source}`;
  const error = failure?.filterKey === filterKey ? failure.message : '';

  useEffect(() => {
    setPbxId('all');
    setSelectedCapture(null);
  }, [siteFilter]);

  useEffect(() => {
    const query = new URLSearchParams({ limit: String(LIVE_LIMIT), pbxId, source, includeStorage: '0' });
    if (siteFilter !== 'all') query.set('siteId', siteFilter);
    const requestKey = `${query}:${refreshKey}`;
    if (!running && lastSnapshot.current === requestKey) return;

    const request = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let consecutiveErrors = 0;
    async function poll() {
      try {
        const next = await apiFetch<SmdrLiveSnapshot>(`/api/v1/smdr/stream?${query}`, { signal: request.signal });
        if (request.signal.aborted) return;
        consecutiveErrors = 0;
        lastSnapshot.current = requestKey;
        setSnapshot({ filterKey, siteFilter, data: next });
        setSelectedCapture(selected => {
          if (!selected || selected.filterKey !== filterKey ||
              !next.controllers.some(c => c.id === selected.line.pbx_id)) return null;
          const current = next.lines.find(line => line.id === selected.line.id);
          if (current) return { filterKey, line: current };
          // A burst can push the pinned line out of the window. A shorter
          // result or a missing line inside the window means it is gone.
          return next.lines.length === LIVE_LIMIT && selected.line.id < next.lines[0].id ? selected : null;
        });
        setFailure(null);
      } catch (err) {
        if (!request.signal.aborted) {
          consecutiveErrors += 1;
          setFailure({ filterKey, message: err instanceof Error ? err.message : 'Unable to load live captures.' });
        }
      } finally {
        if (!request.signal.aborted && running) {
          const delayMs = consecutiveErrors === 0
            ? 2000
            : Math.min(15000, 2000 * (2 ** Math.min(consecutiveErrors, 3)));
          timer = setTimeout(poll, delayMs);
        }
      }
    }

    void poll();
    return () => {
      request.abort();
      clearTimeout(timer);
    };
  }, [pbxId, source, running, refreshKey, filterKey, siteFilter]);

  const controllers = snapshot?.siteFilter === siteFilter ? snapshot.data.controllers : [];
  const visibleControllers = pbxId === 'all' ? controllers : controllers.filter((c) => String(c.id) === pbxId);
  const lines = snapshot?.filterKey === filterKey ? snapshot.data.lines : null;
  const activeSelectedCapture = selectedCapture?.filterKey === filterKey ? selectedCapture.line : null;
  const unavailable = pbxId !== 'all' && !visibleControllers.length;
  const capture = unavailable ? null : activeSelectedCapture ?? lines?.at(-1);
  const outsideWindow = activeSelectedCapture && !lines?.some(line => line.id === activeSelectedCapture.id);
  const emptyMessage = !lines
    ? (error ? null : 'Waiting for collector status and captures…')
    : unavailable ? 'This controller is no longer available in this site selection. Choose another controller or All controllers.'
    : controllers.length ? 'No captures match this controller and source.' : 'No PBX controllers in this site selection.';
  const configuredProfile = controllers.find((controller) => controller.id === capture?.pbx_id)?.parser_profile;
  const profileMismatch = capture?.parsed?.recordType === 'call' && capture.detected_profile &&
    configuredProfile && configuredProfile !== 'auto' && configuredProfile !== capture.detected_profile;

  return (
    <section aria-label="Live verification" className="glass-panel min-w-0 rounded-[18px] overflow-hidden [overflow-wrap:anywhere] ui-view-enter">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--glass-line)] p-4">
        <div>
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <Terminal aria-hidden="true" className="h-4 w-4 text-[var(--dashboard-accent)]" /> Live verification
          </h2>
          <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
            {!running ? 'Updates paused' : error ? 'Retrying connection…' : 'Updating every 2 seconds'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <select aria-label="PBX controller" value={pbxId} onChange={(event) => {
            setPbxId(event.target.value);
            setSelectedCapture(null);
          }} className="glass-input max-w-52 rounded-[11px] px-2.5 py-1.5">
            <option value="all">All controllers</option>
            {unavailable && <option value={pbxId} disabled>Unavailable controller</option>}
            {controllers.map((controller) => (
              <option key={controller.id} value={controller.id}>{controller.name}</option>
            ))}
          </select>
          <select aria-label="Capture source" value={source} onChange={(event) => {
            setSource(event.target.value);
            setSelectedCapture(null);
          }} className="glass-input rounded-[11px] px-2.5 py-1.5">
            <option value="tcp">TCP captures</option>
            <option value="import">Historical imports</option>
            <option value="simulator">Simulator</option>
            <option value="all">All sources</option>
          </select>
          {canManageSmdr && siteFilter === 'all' && snapshot?.data.simulator.listening && (
            <button type="button" disabled={burstSending} onClick={onEmitBurst}
              className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-[11px] px-3 py-1.5 font-medium disabled:opacity-60">
              <Zap aria-hidden="true" className="h-3.5 w-3.5" />
              {burstSending ? 'Sending…' : 'Emit sample burst'}
            </button>
          )}
          <button type="button" onClick={() => setRunning((value) => !value)}
            className="glass-btn-secondary inline-flex items-center gap-1.5 rounded-[11px] px-3 py-1.5 font-medium">
            {running ? <Pause aria-hidden="true" className="h-3.5 w-3.5" /> : <Play aria-hidden="true" className="h-3.5 w-3.5" />}
            {running ? 'Pause' : 'Resume'}
          </button>
        </div>
      </div>

      {error && <p role="alert" className="px-4 pt-3 text-xs text-red-700 dark:text-red-300">
        Updates failed. {error} {lines && 'Showing the last successful update.'} {running ? 'Retrying automatically.' : 'Choose Refresh to retry.'}
      </p>}
      <div className="space-y-4 p-4">
        {visibleControllers.length > 0 && (
          <ul aria-label="Collector connections" className="grid max-h-64 gap-2 overflow-y-auto md:grid-cols-2">
            {visibleControllers.map((controller) => {
              const status = getCollectorStatus(controller);
              return (
                <li key={controller.id} className="glass-subsurface rounded-xl p-3 text-xs">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                    <span className="font-semibold">{controller.name}</span>
                    <span className={status === 'TCP connected'
                      ? 'font-medium text-emerald-700 dark:text-emerald-300'
                      : 'font-medium text-amber-700 dark:text-amber-300'}>
                      {status}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-600 dark:text-slate-400">
                    Profile {controller.parser_profile} · {controller.last_tcp_record_at
                      ? `Last TCP capture ${formatTimestamp(controller.last_tcp_record_at)} UTC`
                      : 'No TCP captures yet'}
                  </p>
                  <p className="mt-1.5">{getCollectorGuidance(controller)}</p>
                </li>
              );
            })}
          </ul>
        )}

        {!capture ? (
          emptyMessage && <p role="status" className="py-6 text-center text-xs text-slate-600 dark:text-slate-400">{emptyMessage}</p>
        ) : (
          <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(13rem,1fr)_minmax(0,3fr)]">
            <div className="min-w-0">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">Recent captures</h3>
                {activeSelectedCapture && (
                  <button type="button" onClick={() => setSelectedCapture(null)}
                    className="glass-btn-secondary rounded-lg px-2 py-1 text-xs">
                    Follow latest
                  </button>
                )}
              </div>
              <ul className="max-h-80 divide-y divide-[var(--glass-line)] overflow-y-auto rounded-xl border border-[var(--glass-line)]">
                {lines?.slice().reverse().map((line) => (
                  <li key={line.id}>
                    <button type="button" aria-pressed={line.id === capture.id} onClick={() => setSelectedCapture({ filterKey, line })}
                      className={`w-full px-3 py-2 text-left text-xs hover:bg-[var(--glass-hover)] ${line.id === capture.id ? 'bg-[var(--accent-soft)]' : ''}`}>
                      <span className="block truncate font-semibold">#{line.id} · {line.pbx_name}</span>
                      <span className="text-slate-600 dark:text-slate-400">
                        {formatTimestamp(line.received_at)} · {line.source_type} · {line.parse_status}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>

            <div className="min-w-0 space-y-3">
              <div>
                <h3 className="text-sm font-semibold">Capture #{capture.id} · {capture.pbx_name}</h3>
                <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400">
                  {formatTimestamp(capture.received_at)} UTC · {capture.source_type} · {capture.record_length} characters
                  {' · '}Profile {capture.detected_profile ?? 'unmatched'}
                </p>
                {outsideWindow && (
                  <p role="status" className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                    Pinned snapshot outside the latest {LIVE_LIMIT} captures. Choose Follow latest to return to live results.
                  </p>
                )}
                {profileMismatch && (
                  <p className="mt-1 text-xs text-amber-700 dark:text-amber-300">
                    Detected profile differs from the current controller setting ({configuredProfile}).
                  </p>
                )}
              </div>
              <div className="grid min-w-0 gap-3 lg:grid-cols-2">
                <div className="glass-subsurface min-w-0 rounded-xl p-3">
                  <h4 className="mb-2 text-xs font-semibold">Raw fixed-width capture</h4>
                  <pre tabIndex={0} aria-label="Raw fixed-width capture" className="raw-smdr-block">{capture.raw_text}</pre>
                </div>
                <div className="glass-subsurface min-w-0 rounded-xl p-3">
                  <h4 className="mb-2 text-xs font-semibold">Stored parser result</h4>
                  <CaptureResult capture={capture} />
                </div>
              </div>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
