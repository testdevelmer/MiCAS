import { useEffect, useState } from 'react';
import { apiFetch } from '../lib/api.ts';
import { Modal } from './ui/Modal.tsx';

interface History {
  asOf: string;
  timeZone: string;
  assignments: Array<{
    id: number;
    full_name: string;
    employee_code: string;
    effective_from: string;
    effective_to: string | null;
    status: 'scheduled' | 'current' | 'past';
  }>;
}

export function ExtensionHistory({ id, number, controller, onClose }: {
  id: number; number: string; controller: string; onClose: () => void;
}) {
  const [data, setData] = useState<History>();
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const request = new AbortController();
    setData(undefined);
    setError('');
    apiFetch<History>(`/api/v1/organization/extensions/${id}/history`, { signal: request.signal })
      .then(result => { if (!request.signal.aborted) setData(result); })
      .catch(err => { if (!request.signal.aborted) setError(err instanceof Error ? err.message : 'Could not load assignments.'); });
    return () => request.abort();
  }, [id, retry]);

  return (
    <Modal open onClose={onClose} ariaLabelledBy="assignment-title" panelClassName="overflow-y-auto p-4 space-y-3 text-xs [overflow-wrap:anywhere]">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 id="assignment-title" className="text-sm font-semibold">Assignments for {number}</h3>
          <p className="app-muted">{controller}{data && ` · As of ${data.asOf} (${data.timeZone})`}</p>
        </div>
        <button type="button" className="glass-btn-secondary shrink-0 whitespace-nowrap px-3 py-2" onClick={onClose}>Close</button>
      </div>
      {error ? (
        <div role="alert" className="space-y-2">
          <p>{error}</p>
          <button type="button" className="glass-btn-secondary shrink-0 whitespace-nowrap px-3 py-2" onClick={() => setRetry(n => n + 1)}>Retry history</button>
        </div>
      ) : !data ? <p role="status">Loading assignments…</p> : !data.assignments.length ? (
        <p>No recorded assignments.</p>
      ) : (
        <ol className="space-y-2">
          {data.assignments.map(row => (
            <li key={row.id} className={`rounded-xl border p-3 ${row.status === 'current'
              ? 'border-[var(--dashboard-accent)] glass-subsurface' : 'border-[var(--glass-line)]'}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-1">
                <strong>{row.full_name}</strong>
                <span className="capitalize text-[11px] font-semibold">{row.status}</span>
              </div>
              <div className="app-muted">{row.employee_code}</div>
              <div className="mt-1 tabular-nums">{row.effective_from} – {row.effective_to || 'Open-ended'}</div>
            </li>
          ))}
        </ol>
      )}
    </Modal>
  );
}
