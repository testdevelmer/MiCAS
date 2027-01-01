import { useEffect, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../lib/api.ts';
import type { OrgData } from '../views/PbxOrganizationView.tsx';
import { Modal } from './ui/Modal.tsx';

export type DirectoryTarget =
  | { kind: 'extension'; identifier: string; pbxId: number; pbxName: string; siteId: number; firstSeenAt: string }
  | { kind: 'trunk'; identifier: string; pbxId: number; pbxName: string }
  | { kind: 'account code'; identifier: string };

const input = 'glass-input w-full px-3 py-2 rounded-[11px] mt-1';
const submit = 'glass-btn-primary px-4 py-2 rounded-[11px] font-semibold disabled:opacity-50';
const field = 'block text-xs font-medium';

function create(path: string, data: unknown) {
  return apiFetch<{ id: number; syncedCalls?: number; effectiveTo?: string }>(`/api/v1/organization/${path}`, {
    method: 'POST', body: JSON.stringify(data),
  });
}

export function ResolveDirectoryEntry({ target, onClose, onSaved }: {
  target: DirectoryTarget;
  onClose: () => void;
  onSaved: (message: string) => void;
}) {
  const [directory, setDirectory] = useState<OrgData>();
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState('');
  const [department, setDepartment] = useState('');
  const [loadAttempt, setLoadAttempt] = useState(0);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const { kind, identifier } = target;
  const isTrunk = kind === 'trunk';
  const isExt = kind === 'extension';
  const parent = isTrunk ? 'trunk group' : 'cost center';
  const creatingParent = !isExt && selection === 'new';
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    setDirectory(undefined);
    apiFetch<OrgData>('/api/v1/organization', { signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setDirectory(data); })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Unable to load directory.');
        }
      });
    return () => controller.abort();
  }, [loadAttempt]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !directory) return;
    const data = new FormData(event.currentTarget);
    const value = (key: string) => String(data.get(key) ?? '').trim();
    setBusy(true);
    setError('');
    setStatus('');
    try {
      // Creating a group or center is a separate, explicit action. Keep it selected for the mapping.
      if (creatingParent) {
        const code = value('code').toUpperCase();
        const name = value('name');
        if (isTrunk) {
          const trunkType = value('type') === 'private' ? 'private' : 'public';
          const { id } = await create('trunk-groups', { pbxId: target.pbxId, groupCode: code, name, trunkType });
          if (!mountedRef.current) return;
          setDirectory({ ...directory, trunkGroups: [...directory.trunkGroups, {
            id, name, group_code: code, trunk_type: trunkType, pbx_id: target.pbxId, pbx_name: target.pbxName,
            tariff_plan_id: null, tariff_plan_name: null,
          }] });
          setSelection(String(id));
          setStatus(`Created trunk group ${code} · ${name} and selected it below. Confirm the mapping to finish.`);
        } else {
          const departmentId = Number(value('departmentId')) || null;
          const { id } = await create('cost-centers', { code, name, departmentId });
          if (!mountedRef.current) return;
          const departmentName = departmentId
            ? directory.departments.find((d) => d.id === departmentId)?.name ?? null
            : null;
          setDirectory({
            ...directory,
            costCenters: [...(directory.costCenters ?? []), { id, code, name, department_name: departmentName }],
          });
          setSelection(String(id));
          setStatus(`Created cost center ${code} · ${name} and selected it below. Confirm the mapping to finish.`);
        }
        return;
      }
      const description = value('description');
      const result = isExt
        ? await create('extensions/resolve', {
            pbxId: target.pbxId, extensionNumber: identifier, effectiveFrom: value('from'),
            owner: selection === 'new' ? {
              employeeCode: value('employeeCode'), fullName: value('fullName'),
              department: department === 'new' ? value('departmentName') : Number(department),
            } : { employeeId: Number(selection) },
          })
        : isTrunk
          ? await create('trunks', { pbxId: target.pbxId, trunkIdentifier: identifier, description, trunkGroupId: Number(selection) })
          : await create('account-codes', { code: identifier, description, costCenterId: Number(selection), billable: data.has('billable') });
      if (!mountedRef.current) return;
      const through = result.effectiveTo ? ' through ' + result.effectiveTo : '';
      if (isTrunk) {
        onSaved(`Mapped trunk ${identifier} on ${target.pbxName}. Prices stay unchanged until you re-rate open calls.`);
        return;
      }
      onSaved(`Mapped ${kind} ${identifier}${through}. ${result.syncedCalls ?? 0} open calls synced.`);
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to save the directory entry.');
      }
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }

  return (
    <Modal open onClose={() => !busy && onClose()} ariaLabelledBy="map-entry" panelClassName="p-5 overflow-y-auto">
      <form className="space-y-4 text-xs" onSubmit={save}>
        <div>
          <h2 id="map-entry" className="font-semibold text-base">{isExt ? 'Assign' : 'Map'} {kind} {identifier}</h2>
          <p className="text-muted mt-1">Organization · {target.kind === 'account code' ? 'All sites' : target.pbxName}</p>
        </div>
        {!directory && !error && <p role="status">Loading directory…</p>}
        {directory && (
          <fieldset disabled={busy} className="space-y-3 min-w-0">
            <label className={field}>
              {isExt ? 'Employee' : isTrunk ? 'Trunk group' : 'Cost center'}
              <select required className={input} value={selection} onChange={(e) => { setSelection(e.target.value); setError(''); setStatus(''); }}>
                <option value="">Select an entry…</option>
                <option value="new">+ New {isExt ? 'employee' : parent}</option>
                {isExt ? directory.employees.map((e) => (
                  <option key={e.id} value={e.id}>{e.full_name} · {e.employee_code} · {e.department_name || 'No department'}{e.site_name ? ` · ${e.site_name}` : ''}</option>
                )) : isTrunk ? directory.trunkGroups.filter((g) => g.pbx_id === target.pbxId).map((g) => (
                  <option key={g.id} value={g.id}>{g.group_code} · {g.name} ({g.trunk_type})</option>
                )) : directory.costCenters?.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.code} · {c.name}{c.department_name ? ` · ${c.department_name}` : ''}
                  </option>
                ))}
              </select>
            </label>
            {isExt ? <>
              {selection === 'new' && <>
                <label className={field}>Employee code<input className={input} name="employeeCode" required minLength={2} maxLength={30}/></label>
                <label className={field}>Full name<input className={input} name="fullName" required minLength={2} maxLength={80}/></label>
                <label className={field}>Department at this site
                  <select className={input} required value={department} onChange={(e) => setDepartment(e.target.value)}>
                    <option value="">Select a department…</option>
                    <option value="new">+ New department</option>
                    {directory.departments.filter((d) => d.site_id === target.siteId).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
                  </select>
                </label>
                {department === 'new' && <label className={field}>Department name<input className={input} name="departmentName" required minLength={2} maxLength={80}/></label>}
              </>}
              <label className={field}>Effective from<input className={input} type="date" name="from" required defaultValue={target.firstSeenAt.slice(0, 10)}/></label>
              <p className="text-muted">The assignment stops when the next recorded assignment begins. Locked calls keep their existing tags.</p>
            </> : creatingParent ? (
              <div key="create-parent" className="space-y-3">
                <label className={field}>Code<input key="code" name="code" className={input} required minLength={isTrunk ? 1 : 2} maxLength={isTrunk ? 20 : 30}/></label>
                <label className={field}>Name<input key="name" name="name" className={input} required minLength={2} maxLength={100}/></label>
                {isTrunk ? <label className={field}>Trunk type
                  <select name="type" className={input}><option value="public">Public</option><option value="private">Private</option></select>
                </label> : <label className={field}>Department
                  <select className={input} name="departmentId">
                    <option value="">No department</option>
                    {directory.departments.map((d) => <option key={d.id} value={d.id}>{d.name} · {d.site_name}</option>)}
                  </select>
                </label>}
                <p className="text-muted">This saves the {parent} in Organization. You can then confirm the mapping.</p>
              </div>
            ) : (
              <div key="map-entry" className="space-y-3">
                <label className={field}>Description<input key="description" name="description" className={input} required={!isTrunk} minLength={isTrunk ? 0 : 2} maxLength={120}/></label>
                {!isTrunk && <label className="flex items-center gap-2"><input type="checkbox" name="billable" defaultChecked/> Billable</label>}
                <p className="text-muted">{isTrunk ? 'Maps this channel on the selected PBX. For a two-trunk route, map both channels before re-rating open calls.' : 'Applies across all sites to open calls with a missing or employee-default cost center.'} Locked calls keep their existing tags.</p>
              </div>
            )}
          </fieldset>
        )}
        {status && (
          <p role="status" className="text-emerald-700 dark:text-emerald-300">
            {status}
          </p>
        )}
        {error && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-red-700 dark:text-red-300">
            <span>{error}</span>
            {!directory && (
              <button
                type="button"
                className="glass-btn-secondary px-2.5 py-1 rounded-[9px] text-xs font-medium"
                onClick={() => setLoadAttempt((n) => n + 1)}
              >
                Retry
              </button>
            )}
          </div>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="glass-btn-secondary px-3 py-2 rounded-[11px]" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className={submit} disabled={!directory || busy}>
            {busy ? 'Saving…' : creatingParent ? 'Create ' + parent : isExt ? 'Assign extension' : 'Save mapping'}
          </button>
        </div>
      </form>
    </Modal>
  );
}
