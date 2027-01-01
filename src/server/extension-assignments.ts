import { db } from './db.ts';
import { snapshotRevision } from './revision.ts';
import { getBusinessTodayIso } from './smdr/tariffs.ts';

// Use the configured business calendar day (site -> enterprise -> Asia/Manila)
// consistently across directory, assignment, and unassignment APIs.
export function assignmentDay(scope?: { pbxId?: number | null; siteId?: number | null }, now: Date = new Date()) {
  return getBusinessTodayIso(scope, now);
}

export const activeAssignment = 'ea.effective_from <= @day AND (ea.effective_to IS NULL OR ea.effective_to >= @day)';

// Legacy labels may contain an employee name. Resolve them against the
// visible assignment, including when reporting on an earlier period.
export const holderLabelSql = `CASE WHEN EXISTS (
  SELECT 1 FROM extension_assignments labels JOIN employees e ON e.id = labels.employee_id
  WHERE labels.extension_id = ext.id AND LOWER(TRIM(ext.label)) = LOWER(TRIM(e.full_name))
) THEN COALESCE(emp.full_name, ext.extension_number) ELSE ext.label END`;

// Use the same indexed projections when listing records and checking a write.
// A future handoff can change without changing the current assignment ID.
const employeeReview = `json_array(e.id, e.employee_code, e.full_name, e.email, e.department_id, e.cost_center_id, e.site_id,
  COALESCE(e.site_id, (SELECT site_id FROM departments WHERE id = e.department_id)),
  (SELECT json_group_array(json_array(a.id, a.effective_from, a.effective_to, x.id, x.pbx_id, x.extension_number) ORDER BY a.id)
   FROM extension_assignments a JOIN extensions x ON x.id = a.extension_id WHERE a.employee_id = e.id))`;
const extensionReview = `json_array(ext.id, ext.pbx_id, ext.extension_number, ext.label, ext.extension_type,
  (SELECT json_group_array(json_array(a.id, a.effective_from, a.effective_to, h.id, h.employee_code, h.full_name) ORDER BY a.id)
   FROM extension_assignments a JOIN employees h ON h.id = a.employee_id WHERE a.extension_id = ext.id))`;

function withRevision<T extends { review: string | null }>({ review, ...row }: T, day: string) {
  return review === null ? row : { ...row, revision: snapshotRevision([day, review]) };
}

export function checkDirectoryRevision(kind: 'employee' | 'extension', id: number, expected: unknown) {
  if (expected === undefined) return; // Older API clients omit the review.
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)) {
    throw Object.assign(new Error('Invalid directory revision.'), { status: 400 });
  }
  const review = db.prepare(kind === 'employee'
    ? `SELECT ${employeeReview} FROM employees e WHERE e.id = ?`
    : `SELECT ${extensionReview} FROM extensions ext WHERE ext.id = ?`).pluck().get(id);
  if (!review || snapshotRevision([assignmentDay(), review]) !== expected) {
    throw Object.assign(new Error(`This ${kind} or its assignment history changed. Review the latest directory before continuing.`),
      { status: 409 });
  }
}

export function directoryHolders(day: string, scope: { scoped: boolean; departmentId: number | null }, editable = false) {
  const review = editable && !scope.scoped;
  // Select one holder per extension, including the final day of a bounded assignment.
  // The same rows supply the Employees tab, so the two directory views cannot disagree.
  const extensions = db.prepare(`
    SELECT ext.id, ext.extension_number, ext.pbx_id, ext.extension_type,
           ${review ? extensionReview : 'NULL'} AS review,
           p.name AS pbx_name, s.name AS site_name, emp.full_name AS assigned_employee,
           holder.id AS assignment_id, holder.employee_id AS assigned_employee_id,
           holder.effective_from, holder.effective_to,
           ${holderLabelSql} AS label,
           ${scope.scoped ? '0 AS history_count, NULL AS previous_employee, NULL AS previous_effective_to' : `
           (SELECT COUNT(*) FROM extension_assignments hist
             WHERE hist.extension_id = ext.id AND hist.effective_to < @day) AS history_count,
           prior.full_name AS previous_employee, past.effective_to AS previous_effective_to,
           upcoming.full_name AS next_employee, future.effective_from AS next_effective_from`}
    FROM extensions ext
    JOIN pbx_systems p ON p.id = ext.pbx_id
    JOIN sites s ON s.id = p.site_id
    LEFT JOIN extension_assignments holder ON holder.id = (
      SELECT ea.id FROM extension_assignments ea WHERE ea.extension_id = ext.id AND ${activeAssignment}
      ORDER BY ea.effective_from DESC, ea.id DESC LIMIT 1
    )
    LEFT JOIN employees emp ON emp.id = holder.employee_id
    ${scope.scoped ? 'WHERE emp.department_id = @departmentId' : `
    LEFT JOIN extension_assignments past ON past.id = (
      SELECT id FROM extension_assignments WHERE extension_id = ext.id AND effective_to < @day
      ORDER BY effective_to DESC, id DESC LIMIT 1
    )
    LEFT JOIN employees prior ON prior.id = past.employee_id
    LEFT JOIN extension_assignments future ON future.id = (
      SELECT id FROM extension_assignments WHERE extension_id = ext.id AND effective_from > @day
      ORDER BY effective_from, id LIMIT 1
    )
    LEFT JOIN employees upcoming ON upcoming.id = future.employee_id`}
    ORDER BY p.id, ext.extension_number
  `).all({ day, departmentId: scope.departmentId }) as Array<{
    id: number; extension_number: string; pbx_id: number; assignment_id: number | null;
    assigned_employee_id: number | null; effective_from: string | null; review: string | null;
  }>;

  const primary = new Map<number, typeof extensions[number]>();
  for (const ext of extensions) {
    const employee = ext.assigned_employee_id;
    if (employee && ext.assignment_id !== null && (primary.get(employee)?.assignment_id ?? 0) < ext.assignment_id) {
      primary.set(employee, ext);
    }
  }
  const employees = db.prepare(`
    SELECT e.*, d.name AS department_name, cc.code AS cost_center_code, s.name AS site_name,
           ${review ? employeeReview : 'NULL'} AS review
    FROM employees e
    LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN cost_centers cc ON cc.id = e.cost_center_id
    LEFT JOIN sites s ON s.id = COALESCE(e.site_id, d.site_id)
    ${scope.scoped ? 'WHERE e.department_id = ?' : ''}
    ORDER BY e.full_name, e.id
  `).all(...(scope.scoped ? [scope.departmentId] : [])) as Array<{ id: number; review: string | null }>;
  return {
    extensions: extensions.map(ext => withRevision(ext, day)),
    employees: employees.map(employee => {
      const ext = primary.get(employee.id);
      return { ...withRevision(employee, day), active_extension_id: ext?.id ?? null, active_extension: ext?.extension_number ?? null,
        active_pbx_id: ext?.pbx_id ?? null, active_effective_from: ext?.effective_from ?? null };
    }),
  };
}

// Once the last matching history row is gone, holderLabelSql can no longer
// distinguish an automatically populated name from a custom desk label.
export function clearHolderLabels(scope: 'employee' | 'site', id: number) {
  const where = scope === 'employee' ? 'emp.id = @id'
    : '(emp.site_id = @id OR (emp.site_id IS NULL AND emp.department_id IN (SELECT id FROM departments WHERE site_id = @id)))';
  db.prepare(`UPDATE extensions AS ext SET label = ext.extension_number
    FROM extension_assignments ea JOIN employees emp ON emp.id = ea.employee_id
    WHERE ea.extension_id = ext.id AND ${where}
      AND LOWER(TRIM(ext.label)) = LOWER(TRIM(emp.full_name))`).run({ id });
}

// Called inside the transaction that also synchronizes open calls. Change only
// the affected interval and keep the next scheduled handoff intact.
export function setExtensionHolder(extensionId: number, employeeId: number | null, from: string, explicitDate = false) {
  const today = assignmentDay();
  // A move releases the employee's current desk. If they are scheduled to
  // move later, the next holder may already own that desk on the move date.
  const day = employeeId !== null && from > today ? from : today;
  const holder = db.prepare(`SELECT id, employee_id, effective_from, effective_to FROM extension_assignments ea
    WHERE extension_id = @extensionId AND ${activeAssignment} ORDER BY effective_from DESC, id DESC LIMIT 1`)
    .get({ extensionId, day }) as { id: number; employee_id: number; effective_from: string; effective_to: string | null } | undefined;
  const same = holder && holder.employee_id === employeeId;
  if (employeeId === null && (!holder || (holder.effective_to && holder.effective_to < from))) return 0;
  if (same && (!explicitDate || holder.effective_from === from)) return 0;

  const conflict = (message: string) => { throw Object.assign(new Error(message), { status: 409 }); };
  if (db.prepare(`SELECT 1 FROM extension_assignments WHERE extension_id = ? AND id != ?
      AND effective_from <= ? AND (effective_to IS NULL OR (effective_to >= ? AND effective_to >= effective_from)) LIMIT 1`)
    .get(extensionId, holder?.id ?? -1, day, from)) {
    conflict('The effective date overlaps an earlier extension assignment.');
  }
  if (same) {
    db.prepare('UPDATE extension_assignments SET effective_from = ? WHERE id = ?').run(from, holder.id);
    return 1;
  }
  if (holder) {
    if (holder.effective_from > from) conflict('Choose a date on or after the current assignment starts.');
    if (holder.effective_from === from) {
      db.prepare(`UPDATE extensions
        SET label = COALESCE((SELECT full_name FROM employees WHERE id = ?), extension_number)
        WHERE id = ? AND LOWER(TRIM(label)) = (SELECT LOWER(TRIM(full_name)) FROM employees WHERE id = ?)`)
        .run(employeeId, extensionId, holder.employee_id);
      db.prepare('DELETE FROM extension_assignments WHERE id = ?').run(holder.id);
    } else {
      db.prepare("UPDATE extension_assignments SET effective_to = date(?, '-1 day') WHERE id = ?").run(from, holder.id);
    }
  }
  if (employeeId !== null) {
    const until = holder?.effective_to ?? db.prepare(`SELECT date(MIN(effective_from), '-1 day')
      FROM extension_assignments WHERE extension_id = ? AND effective_from > ?`).pluck().get(extensionId, day);
    db.prepare('INSERT INTO extension_assignments (extension_id, employee_id, effective_from, effective_to) VALUES (?, ?, ?, ?)')
      .run(extensionId, employeeId, from, until);
  }
  return holder ? 1 : 0;
}
