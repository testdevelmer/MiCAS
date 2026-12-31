import { callCategory } from '../lib/call-category.ts';
import type { CallRecordRow } from '../types/smdr.ts';
import { formatDuration, formatPhp, formatTimestamp } from '../lib/api.ts';
import { formatEmployeeExtension } from '../lib/formatEmployeeExtension.ts';

export type ReportCall = CallRecordRow & { other_party: string };

interface Column {
  label: string;
  value: (call: ReportCall) => string;
  numeric?: boolean;
  className?: string;
}

const columns: Column[] = [
  { label: 'Time', value: c => formatTimestamp(c.started_at), className: 'font-mono' },
  { label: 'Extension / Employee', value: c => formatEmployeeExtension(c.employee_name, c.resolved_extension || 'Trunk/System') },
  { label: 'Site / Trunk', value: c => {
    const trunk = c.trunk_group_name
      ? c.trunk_group_name + (c.trunk_identifier ? ' (' + c.trunk_identifier + ')' : '')
      : c.trunk_identifier || 'No Trunk';
    return c.site_name + ' · ' + trunk;
  } },
  { label: 'Other Party', value: c => c.other_party, className: 'font-mono' },
  { label: 'Dir / Dest', value: c => callCategory(c.direction, c.destination_type) },
  { label: 'Talk', numeric: true, value: c => formatDuration(c.total_duration_sec) },
  { label: 'Carrier Cost', numeric: true, value: c => formatPhp(c.base_cost_centavos) },
  { label: 'Internal', numeric: true, value: c => formatPhp(c.subscriber_charge_centavos) },
  { label: 'VAT', numeric: true, value: c => formatPhp(c.tax_centavos) },
  { label: 'Total incl. VAT', numeric: true, value: c => formatPhp(c.subscriber_charge_centavos + c.tax_centavos),
    className: 'font-semibold text-[var(--dashboard-accent)]' },
  { label: 'Rule', value: c => c.matched_rule_name || c.rate_version_name || '—' },
];

export function ReportCallsTable({ calls, onInspect }: { calls: ReportCall[]; onInspect: (id: number) => void }) {
  return (
    <table aria-label="Matching calls" className="w-full text-xs @max-[1040px]:block">
      <thead className="glass-subsurface border-b border-[var(--glass-line)] sticky top-0 z-10 @max-[1040px]:sr-only">
        <tr>
          {columns.map(col => (
            <th key={col.label} scope="col" className={`px-2 py-2 font-medium ${col.numeric ? 'text-right' : 'text-left'}`}>
              {col.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody className="@max-[1040px]:block divide-y divide-[var(--glass-line)]">
        {calls.map(call => (
          <tr key={call.id} onClick={() => onInspect(call.id)}
            className="hover:bg-[var(--glass-hover)] cursor-pointer @max-[1040px]:grid @max-[1040px]:grid-cols-2 @max-[1040px]:gap-2 @max-[1040px]:p-4 @min-[520px]:@max-[1040px]:grid-cols-4">
            {columns.map((col, index) => (
              <td key={col.label} className={`align-top @min-[1040px]:p-2 first:col-span-2 ${col.className ?? ''} ${col.numeric ? 'font-mono tabular-nums @min-[1040px]:text-right' : ''}`}>
                <span aria-hidden="true" className="hidden @max-[1040px]:block app-muted font-sans font-normal text-[11px]">{col.label}</span>
                {index === 0 ? (
                  <button type="button" aria-label={`Inspect call #${call.id}`} title="Inspect call and charge details"
                    onClick={(e) => { e.stopPropagation(); onInspect(call.id); }}
                    className="text-[var(--dashboard-accent)] font-semibold underline underline-offset-2">
                    {col.value(call)}
                  </button>
                ) : col.value(call)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
