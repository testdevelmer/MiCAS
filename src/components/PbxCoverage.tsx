import { useRef, useState, type KeyboardEvent } from 'react';

export interface CoverageDay {
  date: string;
  hours: Array<{ hour: number; state: 'ok' | 'gap' | 'none'; count: number }>;
}

const legend = {
  ok: { label: 'Calls recorded', color: 'bg-emerald-600 dark:bg-emerald-500' },
  gap: { label: 'Connection gap', color: 'bg-red-600 dark:bg-red-500' },
  none: { label: 'No data', color: 'bg-slate-200 dark:bg-slate-800 border border-line' },
};

const rowClass = 'grid grid-cols-[repeat(24,minmax(0,1fr))] gap-[3px] items-center';
const shortDay = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short' });

function describe(day: CoverageDay, hour: CoverageDay['hours'][number]) {
  const count = hour.count.toLocaleString();
  return `${day.date} ${String(hour.hour).padStart(2, '0')}:00 · ${count} ${hour.count === 1 ? 'call' : 'calls'} · ${legend[hour.state].label}`;
}

export function PbxCoverage({ days }: { days: CoverageDay[] }) {
  // The API supplies 24 hourly buckets per day in chronological order.
  const rows = days.slice().reverse();
  const [selected, setSelected] = useState(0);
  const cells = useRef<Array<HTMLButtonElement | null>>([]);
  const maxCells = rows.length * 24;
  const safeSelected = maxCells > 0 ? Math.min(selected, maxCells - 1) : 0;
  const current = rows[Math.floor(safeSelected / 24)];
  const activeHour = current?.hours[safeSelected % 24];
  if (!current || !activeHour) return null;

  function move(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const hour = index % 24;
    let next = index;
    switch (event.key) {
      case 'ArrowLeft': if (hour > 0) next--; break;
      case 'ArrowRight': if (hour < 23) next++; break;
      case 'ArrowUp': next -= 24; break;
      case 'ArrowDown': next += 24; break;
      case 'Home': next -= hour; break;
      case 'End': next += 23 - hour; break;
      default: return;
    }
    event.preventDefault();
    cells.current[next]?.focus();
  }

  return (
    <section className="glass-panel rounded-[18px] overflow-hidden text-xs">
      <div className="px-5 py-4 border-b border-line flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-strong">Hourly call coverage</h2>
          <p className="text-muted mt-1">
            {days[0].date} to {rows[0].date} · Seven days ending with the latest call in scope, or today if there are no calls.
          </p>
        </div>
        <div className="flex flex-wrap gap-x-4 gap-y-2 text-muted">
          {Object.values(legend).map(item => (
            <span key={item.label} className="inline-flex items-center gap-1.5">
              <span aria-hidden="true" className={`size-2.5 rounded-[2px] ${item.color}`} />
              {item.label}
            </span>
          ))}
        </div>
      </div>
      <div className="px-5 pt-4 flex flex-wrap justify-between gap-2">
        <output className="font-semibold tabular-nums">{describe(current, activeHour)}</output>
        <p className="text-muted">Select an hour or use the arrow keys.</p>
      </div>
      <div role="region" aria-label="Hourly SMDR coverage matrix" className="mx-4 flex gap-2">
        <div className="shrink-0 pt-4 space-y-1.5 text-muted tabular-nums">
          {rows.map(day => (
            <div key={day.date} className="h-6 flex items-center">{shortDay.format(new Date(day.date + 'T00:00:00Z'))}</div>
          ))}
        </div>
        <div className="min-w-0 flex-1 overflow-x-auto py-4">
          <div className="min-w-[653px] px-1 space-y-1.5">
            {rows.map((day, row) => (
              <div key={day.date} className={rowClass}>
                {day.hours.map(h => {
                  const index = row * 24 + h.hour;
                  const label = describe(day, h);
                  return (
                    <button key={h.hour} ref={node => { cells.current[index] = node; }}
                      type="button" aria-label={label} title={label} aria-pressed={safeSelected === index}
                      tabIndex={safeSelected === index ? 0 : -1}
                      onFocus={() => setSelected(index)} onClick={() => setSelected(index)}
                      onKeyDown={event => move(event, index)}
                      className={`h-6 rounded-[4px] hover:brightness-90 aria-pressed:ring-2 aria-pressed:ring-current ${legend[h.state].color}`}>
                      {h.state === 'gap' && <span aria-hidden="true" className="font-bold text-white">!</span>}
                    </button>
                  );
                })}
              </div>
            ))}
            <div className={rowClass} aria-hidden="true">
              {rows[0].hours.map(({ hour }) => (
                <span key={hour} className="text-center text-[11px] font-mono text-muted">{String(hour).padStart(2, '0')}</span>
              ))}
            </div>
          </div>
        </div>
      </div>
      <p className="px-5 pb-4 text-muted">A gap marks an hour with a connection error or disconnect and no calls. Reconnecting cannot recover records already sent by the PBX.</p>
    </section>
  );
}
