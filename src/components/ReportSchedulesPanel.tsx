import { departmentLabel, type DepartmentOption } from '../lib/departmentLabel.ts';
import { useUnsavedChanges } from '../lib/unsavedChanges.tsx';
import { Plus, RefreshCw } from 'lucide-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ApiError, apiDownload, apiFetch, formatTimestamp, newRequestKey } from '../lib/api.ts';
import type { ReportScheduleRun, ReportSettings, SavedReport } from '../types/smdr.ts';

export interface ReportSchedule {
  id: number;
  name: string;
  report_type: string;
  reportName: string;
  revision: string;
  invalid_settings: boolean;
  scope_error?: string;
  frequency: string;
  format: string;
  recipients: string;
  enabled: number;
  configured: number;
  missing_settings: number;
  site_id: number | null;
  department_id: number | null;
  department_unassigned: number | null;
}

interface Props {
  schedules: ReportSchedule[];
  catalogError: string;
  sites: { id: number; name: string }[];
  departments: DepartmentOption[];
  siteId?: number;
  reportType: string;
  reportName: string;
  current?: ReportSettings;
  saved: SavedReport[];
  refreshKey: number;
  reload: () => Promise<void>;
  onDeliveryActivity: () => void;
}

const button = 'glass-btn-secondary rounded-[10px] px-3 py-2 font-medium disabled:opacity-50';
const primary = 'glass-btn-primary rounded-[10px] px-3 py-2 font-semibold disabled:opacity-50';
const input = 'glass-input min-w-0 w-full rounded-[10px] px-2.5 py-2';
const label = 'flex flex-col gap-1 min-w-0 font-medium';
const errorStyle = 'text-red-700 dark:text-red-300';
const monthly = 'Monthly department chargeback';
const weekly = 'Weekly call exceptions';

const runLabels: Record<string, string> = {
  unknown: 'Delivery unconfirmed', completed: 'Mail submitted', failed: 'Failed', interrupted: 'Interrupted', running: 'Generating report',
  exported: 'Preparing delivery', retrying: 'Delivery queued', unconfigured: 'Export only · Mail not configured',
};
const deliveryLabels: Record<string, string> = {
  unconfigured: 'Mail not configured', submitted: 'Accepted by mail transport',
  retrying: 'Queued for automatic retry', pending: 'Pending delivery', failed: 'Delivery failed',
};

function RunHistory({ id, refreshKey }: { id: number; refreshKey: number }) {
  const [runs, setRuns] = useState<ReportScheduleRun[]>();
  const [error, setError] = useState('');
  const [version, setVersion] = useState(0);
  const [downloadError, setDownloadError] = useState('');
  const [downloadingRunId, setDownloadingRunId] = useState<number | null>(null);
  const activeKeyRef = useRef('');
  useEffect(() => {
    const key = `${id}:${refreshKey}:${version}`;
    activeKeyRef.current = key;
    const controller = new AbortController();
    setError('');
    setDownloadError('');
    setDownloadingRunId(null);
    setRuns(undefined);
    apiFetch<{ runs: ReportScheduleRun[] }>(`/api/v1/reports/schedules/${id}/runs`, { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setRuns(data.runs); })
      .catch(err => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Unable to load run history.');
        }
      });
    return () => {
      controller.abort();
      activeKeyRef.current = '';
    };
  }, [id, refreshKey, version]);

  return (
    <section aria-label="Run history" className="glass-subsurface rounded-xl p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Run history</h3>
        <button type="button" className={button} aria-disabled={!runs && !error} onClick={() => { if (runs || error) setVersion(v => v + 1); }}>
          <RefreshCw aria-hidden="true" className={`inline size-3 mr-1 ${!runs && !error ? 'animate-spin' : ''}`} />{error ? 'Retry history' : 'Refresh history'}
        </button>
      </div>
      {runs && <span className="sr-only" role="status">{runs.length} scheduled runs loaded.</span>}
      {error ? <p className={errorStyle} role="alert">{error}</p> :
        !runs ? <p role="status">Loading run history…</p> :
        !runs.length ? <p>No recorded runs.</p> :
        <ul className="max-h-80 overflow-auto divide-y divide-[var(--glass-line)]">
          {runs.map(run => (
            <li key={run.id} className="space-y-1.5 py-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <strong className={['failed', 'unknown'].includes(run.status) ? errorStyle : ''}>{runLabels[run.status] ?? run.status}</strong>
                  <p>{run.start_date} to {run.end_date}</p>
                  <p className="app-muted">Started {formatTimestamp(run.started_at)} UTC</p>
                </div>
                {run.job_id && !run.file_available && <span className="app-muted">Export file unavailable</span>}
                {run.job_id && run.file_available && (
                  <button
                    type="button"
                    className={button}
                    disabled={downloadingRunId !== null}
                    onClick={() => {
                      if (downloadingRunId !== null) return;
                      const reqKey = activeKeyRef.current;
                      setDownloadError('');
                      setDownloadingRunId(run.id);
                      apiDownload(`/api/v1/reports/${run.job_id}/download`, run.file_name || 'scheduled-report')
                        .catch(err => {
                          if (activeKeyRef.current === reqKey) {
                            if (err instanceof ApiError && err.status === 404) {
                              setRuns(rows => rows?.map(row => row.id === run.id ? { ...row, file_available: false } : row));
                            }
                            setDownloadError(err instanceof Error ? err.message : 'Unable to download export.');
                          }
                        })
                        .finally(() => {
                          if (activeKeyRef.current === reqKey) {
                            setDownloadingRunId(current => (current === run.id ? null : current));
                          }
                        });
                    }}
                  >
                    {downloadingRunId === run.id ? 'Downloading…' : 'Download export'}
                  </button>
                )}
              </div>
              {run.error && <p className={errorStyle}>{run.error}</p>}
              {run.deliveries.map(delivery => (
                <p key={delivery.recipient}>{delivery.recipient} · {deliveryLabels[delivery.status] ?? delivery.status}
                  {delivery.error && ` · ${delivery.error}`}</p>
              ))}
            </li>
          ))}
        </ul>}
      {downloadError && <p className={errorStyle} role="alert">{downloadError}</p>}
    </section>
  );
}

export function ReportSchedulesPanel({
  schedules, catalogError, sites, departments, siteId, reportType, reportName, current, saved, refreshKey, reload, onDeliveryActivity,
}: Props) {
  const [adding, setAdding] = useState(false);
  const addTrigger = useRef<HTMLButtonElement>(null);
  const editTrigger = useRef<HTMLButtonElement | null>(null);
  const restoreFocus = useRef<HTMLButtonElement | null>(null);
  const [preset, setPreset] = useState('monthly');
  const [name, setName] = useState(monthly);
  const [frequency, setFrequency] = useState('monthly');
  const [historyId, setHistoryId] = useState<number>();
  const [editing, setEditing] = useState<{ id: number; recipients: string; draft: string; revision: string }>();
  const recipientInput = useRef<HTMLInputElement>(null);
  const [newRecipients, setNewRecipients] = useState('');
  const [format, setFormat] = useState('pdf');
  const [reviewed, setReviewed] = useState<string>();
  const [unconfirmed, setUnconfirmed] = useState<{ key: string; body: string }>();
  const hasDraft = Boolean(newRecipients || preset !== 'monthly' || name !== monthly ||
    frequency !== 'monthly' || format !== 'pdf');
  useUnsavedChanges(hasDraft || editing?.draft !== editing?.recipients, 'schedule-recipients');
  const pendingRuns = useRef(new Map<number, { key: string; revision: string }>());
  const changing = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  const [busy, setBusy] = useState<number>();
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const waiting = busy !== undefined || Boolean(catalogError);
  useEffect(() => {
    if (waiting || !restoreFocus.current) return;
    const target = restoreFocus.current;
    restoreFocus.current = null;
    if (document.activeElement === document.body) target.focus();
  }, [waiting, editing, adding]);

  function closeRecipients() {
    restoreFocus.current = editTrigger.current;
    setEditing(undefined);
  }

  function sourceFor(value: string) {
    const selected = saved.find(item => 'saved:' + item.id === value);
    const source = value === 'current' ? current : value.startsWith('saved:') ? selected?.filters :
      { siteId, groupBy: value === 'weekly' ? 'call' : 'dept' };
    const template = value === 'monthly' ? 'monthly_accounting' : value === 'weekly' ? 'unanswered_failed' :
      selected?.reportType ?? reportType;
    // The cadence determines dates. Everything else affects what recipients receive.
    const { startDate, endDate, ...settings } = source ?? {};
    return { selected, template, settings: source ? settings : undefined,
      signature: source ? JSON.stringify([template, settings]) : undefined };
  }
  const { selected, settings, template, signature } = sourceFor(preset);
  const missingScope = settings && (
    (settings.siteId !== undefined && !sites.some(site => site.id === settings.siteId)) ||
    (typeof settings.departmentId === 'number' && !departments.some(dept => dept.id === settings.departmentId))
  );
  const needsReview = settings && signature !== reviewed;
  const creation = { name: name.trim(), reportType: template, filters: settings, frequency,
    activateExecution: true, format, recipients: newRecipients.trim(), enabled: true };
  const creationBody = JSON.stringify(creation);
  const changedAfterSave = !!unconfirmed && unconfirmed.body !== creationBody;

  function scope(site?: number | null, department?: ReportSettings['departmentId'] | null) {
    const location = site ? sites.find(s => s.id === site)?.name ?? `Site #${site}` : 'All sites';
    const option = departments.find(d => d.id === department);
    const team = department === 'unassigned' ? 'Unassigned' : department
      ? (option ? departmentLabel(option) : `Unavailable department #${department}`) : 'All departments';
    return location + ' · ' + team;
  }

  async function change(id: number, task: () => Promise<string | { error: string }>) {
    if (waiting || changing.current) return;
    changing.current = true;
    setBusy(id);
    setError('');
    setMessage('');
    try {
      const outcome = await task();
      if (mountedRef.current) {
        if (typeof outcome === 'string') setMessage(outcome);
        else setError(outcome.error);
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to update schedule.');
      }
    }
    if (!mountedRef.current) {
      changing.current = false;
      return;
    }
    // A conflict also needs a fresh recipient list. The parent keeps refresh
    // failures separate so they cannot hide the result of the mutation.
    try {
      await reload();
    } catch {
      if (mountedRef.current) {
        setError('Could not refresh schedules. Check the run history before trying again.');
      }
    } finally {
      changing.current = false;
      if (mountedRef.current) setBusy(undefined);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!settings || missingScope || needsReview || changedAfterSave) return;
    void change(0, async () => {
      const requestKey = unconfirmed?.key ?? newRequestKey();
      let receipt: { id: number; replayed?: boolean };
      try {
        receipt = await apiFetch('/api/v1/reports/schedules', {
          method: 'POST', body: JSON.stringify({ ...creation, requestKey }),
        });
      } catch (err) {
        if (err instanceof ApiError && err.status < 500 && err.status !== 408) throw err;
        if (mountedRef.current) setUnconfirmed({ key: requestKey, body: creationBody });
        return { error: 'Save unconfirmed. Retry this save to check the result without creating a duplicate schedule.' };
      }
      if (!mountedRef.current) return '';
      setUnconfirmed(undefined);
      restoreFocus.current = addTrigger.current;
      setAdding(false);
      setNewRecipients('');
      setFormat('pdf');
      setPreset('monthly');
      setName(monthly);
      setFrequency('monthly');
      setReviewed(undefined);
      return receipt.replayed ? `Confirmed existing schedule “${name.trim()}”.` : `Added schedule “${name.trim()}”.`;
    });
  }

  function reviewRecipients(schedule: ReportSchedule, draft: string) {
    setEditing({ id: schedule.id, recipients: schedule.recipients, revision: schedule.revision, draft });
    setError('');
    recipientInput.current?.focus();
  }

  function update(schedule: ReportSchedule, changes: { recipients?: string; enabled?: boolean; activateExecution?: boolean }) {
    if (editing?.id === schedule.id && editing.revision !== schedule.revision) return;
    void change(schedule.id, async () => {
      const expectedRecipients = editing?.id === schedule.id ? editing.recipients : schedule.recipients;
      await apiFetch(`/api/v1/reports/schedules/${schedule.id}`, {
        method: 'PUT', body: JSON.stringify({ ...changes, expectedRecipients, expectedRevision: schedule.revision }),
      });
      if (changes.recipients !== undefined) {
        if (mountedRef.current) {
          closeRecipients();
          onDeliveryActivity();
        }
        return `Updated recipients for “${schedule.name}”.`;
      }
      return `“${schedule.name}” ${changes.enabled ? 'activated' : 'paused'}.`;
    });
  }

  function run(schedule: ReportSchedule) {
    void change(schedule.id, async () => {
      const prior = pendingRuns.current.get(schedule.id);
      const requestKey = prior?.revision === schedule.revision ? prior.key : newRequestKey();
      pendingRuns.current.set(schedule.id, { key: requestKey, revision: schedule.revision });
      let result: Pick<ReportScheduleRun, 'status' | 'error'> & { replayed?: boolean };
      try {
        result = await apiFetch<typeof result>(`/api/v1/reports/schedules/${schedule.id}/run`, {
          method: 'POST', body: JSON.stringify({ requestKey, expectedRecipients: schedule.recipients,
            expectedRevision: schedule.revision }),
        });
      } catch (err) {
        if (err instanceof ApiError && err.status < 500 && err.status !== 408) {
          pendingRuns.current.delete(schedule.id);
          throw err;
        }
        if (mountedRef.current) {
          setHistoryId(schedule.id);
          onDeliveryActivity();
        }
        return { error: `Could not confirm “${schedule.name}”. Retry this run to check its result without sending twice.` };
      }
      if (result.status !== 'running' && result.status !== 'exported') pendingRuns.current.delete(schedule.id);
      if (mountedRef.current) {
        setHistoryId(schedule.id);
        onDeliveryActivity();
      }
      if (result.status === 'unknown') {
        return { error: `“${schedule.name}” · ${result.error || 'Delivery unconfirmed. Check the delivery log.'}` };
      }
      if (result.status === 'failed' || result.status === 'interrupted') {
        return { error: `“${schedule.name}” failed. ${result.error || 'Check the run history.'}` };
      }
      return `“${schedule.name}” · ${runLabels[result.status] ?? result.status}${result.replayed ? " · Existing run retrieved" : ""}`;
    });
  }

  return (
    <section aria-label="Scheduled reports" className="@container glass-panel rounded-[18px] text-xs [overflow-wrap:anywhere]">
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 py-4">
        <div className="space-y-1">
          <h2 className="text-sm font-semibold">Scheduled reports</h2>
          <p className="app-muted">Runs at 06:00 in the enterprise time zone for the previous completed period.</p>
        </div>
        <button type="button" ref={addTrigger} className={button} disabled={waiting} aria-expanded={adding} onClick={() => {
          if (!adding && !hasDraft) setReviewed(signature);
          setAdding(!adding);
        }}>
          {!adding && <Plus aria-hidden="true" className="inline size-3.5 mr-1" />}{adding ? 'Close' : hasDraft ? 'Resume draft' : 'Add schedule'}
        </button>
      </header>
      {message && <p className="px-4 pb-3" role="status">{message}</p>}
      {error && <p className={errorStyle + ' px-4 pb-3'} role="alert">{error}</p>}
      {catalogError && <div role="alert" className={errorStyle + ' px-4 pb-3 flex flex-wrap items-center gap-2'}>
        <span>Schedules may be out of date. {catalogError}</span>
        <button type="button" className={button} onClick={() => void reload()}>Retry schedules</button>
      </div>}
      {adding && <form aria-label="New schedule" onSubmit={create}>
        <fieldset disabled={waiting} className="glass-subsurface p-4 min-w-0 grid grid-cols-1 @min-[450px]:grid-cols-2 @min-[820px]:grid-cols-4 gap-3 items-end">
          <label className={label}>Report preset
            <select value={preset} className={input} onChange={e => {
              const value = e.target.value;
              setReviewed(sourceFor(value).signature);
              setPreset(value);
              if (value === 'monthly' || value === 'weekly') {
                setFrequency(value);
                setName(value === 'weekly' ? weekly : monthly);
              } else {
                setName(value === 'current' ? reportName : saved.find(item => 'saved:' + item.id === value)?.name ?? '');
              }
            }}>
              <option value="monthly">{monthly}</option>
              <option value="weekly">{weekly}</option>
              <option value="current">Current report settings</option>
              {preset.startsWith('saved:') && !selected && <option value={preset} disabled>Saved report unavailable</option>}
              {saved.map(item => <option key={item.id} value={'saved:' + item.id}>{item.name}</option>)}
            </select>
          </label>
          <label className={label}>Schedule name
            <input className={input} required minLength={2} maxLength={100} value={name} onChange={e => setName(e.target.value)} />
          </label>
          <label className={label}>Cadence
            <select value={frequency} onChange={e => setFrequency(e.target.value)} className={input}>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly · Monday</option>
              <option value="monthly">Monthly · First day</option>
            </select>
          </label>
          <label className={label}>Format
            <select name="format" value={format} onChange={e => setFormat(e.target.value)} className={input}>
              <option value="pdf">PDF</option><option value="xlsx">Excel (.xlsx)</option><option value="csv">CSV</option>
            </select>
          </label>
          <label className={label + ' @min-[450px]:col-span-2'}>Recipients
            <input className={input} name="recipients" value={newRecipients} onChange={e => setNewRecipients(e.target.value)} required maxLength={1000} placeholder="finance@example.com, ops@example.com" />
          </label>
          <div className="flex flex-wrap gap-3 items-center justify-between @min-[450px]:col-span-2">
            <p aria-live="polite" className="flex-1 min-w-32">{settings ? scope(settings.siteId, settings.departmentId) :
              preset === 'current' ? 'A valid preview is required.' : 'Choose an available saved report.'}</p>
            <button type="submit" className={primary} disabled={!settings || missingScope || needsReview || changedAfterSave || name.trim().length < 2 || !newRecipients.trim()}>
              {busy === 0 ? 'Saving…' : unconfirmed && !changedAfterSave ? 'Retry save' : 'Save schedule'}
            </button>
          </div>
          {missingScope && <p role="alert" className={errorStyle + ' col-span-full'}>
            This site or department is unavailable. Choose another report or update the filters.
          </p>}
          {changedAfterSave && <div className="col-span-full flex flex-wrap items-center gap-2">
            <p role="alert">The earlier save may have succeeded. Check the schedule list before saving a different draft.</p>
            <button type="button" className={button} onClick={() => { setUnconfirmed(undefined); setError(''); }}>
              Treat as new schedule
            </button>
          </div>}
          {!missingScope && needsReview && <div className="col-span-full flex flex-wrap items-center gap-2">
            <p role="alert">Report settings changed. Check the recipients before using {preset === 'current' ? reportName : name} for {scope(settings.siteId, settings.departmentId)}.</p>
            <button type="button" className={button} onClick={() => setReviewed(signature)}>Use updated settings</button>
          </div>}
        </fieldset>
      </form>}
      {!catalogError && !schedules.length && <p className="px-4 pb-4 app-muted">No scheduled deliveries configured.</p>}
      {schedules.map(s => (
        <article key={s.id} aria-label={s.name} className="min-w-0 [overflow-wrap:anywhere] space-y-3 border-t border-[var(--glass-line)] px-4 py-3">
          <div className="grid grid-cols-1 @min-[760px]:grid-cols-[minmax(0,1fr)_auto] gap-3 items-center">
            <div className="space-y-1">
              <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <h3 className="font-semibold">{s.name}</h3>
                <span className="app-muted capitalize">{s.frequency} · {s.format.toUpperCase()}</span>
                <span className={!s.invalid_settings && s.configured && s.enabled ? 'text-emerald-700 dark:text-emerald-400' : 'app-muted'}>
                  {s.invalid_settings ? 'Needs attention' : s.configured ? s.enabled ? 'Active' : 'Paused' : 'Setup required'}
                </span>
              </div>
              <p className="app-muted">{s.reportName}</p>
              {s.invalid_settings
                ? <p className={errorStyle}>
                  {s.scope_error ?? 'The report or its saved filters are unavailable.'}{' '}
                  {s.configured && s.enabled ? 'Pause this schedule and recreate it before sending.' : 'Create a replacement schedule before sending.'}
                </p>
                : <p className="app-muted">{scope(s.site_id, s.department_unassigned ? 'unassigned' : s.department_id)}</p>}
              <p>{s.recipients}</p>
              {Boolean(s.missing_settings) && <p className="text-amber-800 dark:text-amber-200">
                This older schedule has no saved filters. Enabling it includes all sites and departments.
              </p>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={button} aria-expanded={historyId === s.id} disabled={waiting}
                onClick={() => setHistoryId(historyId === s.id ? undefined : s.id)}>
                {historyId === s.id ? 'Close history' : 'History'}
              </button>
              <button type="button" className={button} disabled={waiting || editing !== undefined}
                onClick={event => {
                  editTrigger.current = event.currentTarget;
                  setEditing({ id: s.id, recipients: s.recipients, draft: s.recipients, revision: s.revision });
                }}>Edit recipients</button>
              {s.configured ? <>
                <button type="button" className={button} disabled={waiting || editing?.id === s.id || (s.invalid_settings && !s.enabled)}
                  onClick={() => update(s, { enabled: !s.enabled })}>{s.enabled ? 'Pause' : 'Resume'}</button>
                <button type="button" className={button} disabled={waiting || editing?.id === s.id || s.invalid_settings}
                  onClick={() => run(s)}>
                  {pendingRuns.current.get(s.id)?.revision === s.revision ? 'Retry run' : 'Run now'}
                </button>
              </> : <button type="button" className={button} disabled={waiting || editing?.id === s.id || s.invalid_settings}
                onClick={() => update(s, { activateExecution: true, enabled: true })}>Enable runs</button>}
            </div>
          </div>
          {editing?.id === s.id && <form aria-label="Edit recipients" className="space-y-2" onSubmit={event => {
            event.preventDefault();
            update(s, { recipients: editing.draft });
          }}>
            <label className={label}>Recipients
              <input className={input} name="recipients" ref={recipientInput} autoFocus value={editing.draft}
                onChange={event => setEditing({ ...editing, draft: event.target.value })} required maxLength={1000} disabled={waiting} />
            </label>
            <p className="app-muted">Use commas to separate up to 20 addresses. Removing an address stops its queued reports.</p>
            {editing.revision !== s.revision && <div className="glass-notice p-3 rounded-xl space-y-2">
              <p>The schedule changed while you were editing. Review its settings and current recipients above.</p>
              <div className="flex flex-wrap gap-2">
                <button type="button" className={button} disabled={waiting}
                  onClick={() => reviewRecipients(s, s.recipients)}>Use current list</button>
                <button type="button" className={button} disabled={waiting}
                  onClick={() => reviewRecipients(s, editing.draft)}>Keep my draft</button>
              </div>
            </div>}
            <div className="flex gap-2 flex-wrap">
              <button type="submit" className={primary} disabled={waiting || editing.revision !== s.revision || !editing.draft.trim()}>Save recipients</button>
              <button type="button" className={button} disabled={busy !== undefined} onClick={closeRecipients}>Cancel</button>
            </div>
          </form>}
          {historyId === s.id && <RunHistory id={s.id} refreshKey={refreshKey} />}
        </article>
      ))}
    </section>
  );
}
